import { toWindowsPath } from "./lib.js";

const MAX_ITEMS = 128;
const MAX_BYTES = 1024 * 1024;
const CHUNK = 8192;
const METADATA_MS = 30000;
const FILE_MS = 300000;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DRIVE = /^[A-Za-z]:\\/;
const WSL_UNC = /^\\\\(?:wsl\$|wsl\.localhost)\\([^\\]+)(?:\\|$)/i;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
// A single source for lexical checks; each filesystem helper enforces it itself.
const UNSAFE_SEGMENT = String.raw`[\x00-\x1f<>:"|?*\\/]|[ .]$|^(?:\.git$|(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$))`;
const INVALID_SEGMENT = new RegExp(UNSAFE_SEGMENT, "i");

// The mod runtime need not provide Node, DOM encoding APIs, or a shell.
function utf8(text) {
  return encodeURIComponent(text).replace(/%([\dA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}
function fromUtf8(bytes) {
  return decodeURIComponent(bytes.replace(/[^A-Za-z0-9]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`));
}
function base64(bytes) {
  let result = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes.charCodeAt(i), b = bytes.charCodeAt(i + 1) || 0, c = bytes.charCodeAt(i + 2) || 0;
    result += ALPHABET[a >> 2] + ALPHABET[((a & 3) << 4) | (b >> 4)] +
      (i + 1 < bytes.length ? ALPHABET[((b & 15) << 2) | (c >> 6)] : "=") +
      (i + 2 < bytes.length ? ALPHABET[c & 63] : "=");
  }
  return result;
}
function unbase64(text) {
  if (typeof text !== "string" || text.length > 4 * Math.ceil(CHUNK / 3) ||
      text.length % 4 || /[^A-Za-z0-9+/=]/.test(text) || !/^[^=]*={0,2}$/.test(text)) throw malformed();
  let bytes = "";
  for (let i = 0; i < text.length; i += 4) {
    const a = ALPHABET.indexOf(text[i]), b = ALPHABET.indexOf(text[i + 1]);
    const c = ALPHABET.indexOf(text[i + 2]), d = ALPHABET.indexOf(text[i + 3]);
    if (a < 0 || b < 0 || (c < 0 && ((b & 15) || d >= 0)) || (d < 0 && c >= 0 && (c & 3))) throw malformed();
    bytes += String.fromCharCode((a << 2) | (b >> 4));
    if (c >= 0) bytes += String.fromCharCode(((b & 15) << 4) | (c >> 2));
    if (d >= 0) bytes += String.fromCharCode(((c & 3) << 6) | d);
  }
  return bytes;
}
function encodedCommand(text) {
  let bytes = "";
  for (let i = 0; i < text.length; ++i) {
    const c = text.charCodeAt(i);
    bytes += String.fromCharCode(c & 255, c >> 8);
  }
  const encoded = base64(bytes);
  if (encoded.length > 32000) throw new Error("Windows clipboard command is too large");
  return encoded;
}
function malformed() { return new Error("Windows clipboard returned incomplete or invalid metadata"); }
function uncertain(path, cause) {
  return Object.assign(new Error(`Could not verify the clipboard operation for ${path}: ${cause.message}`), { uncertain: true });
}
function checkCurrent(current) {
  if (current && !current()) throw new Error("Clipboard operation is no longer current");
}
function validSequence(value) { return Number.isInteger(value) && value > 0 && value <= 0xffffffff; }
function validSegment(value) {
  return typeof value === "string" && value.length > 0 && !INVALID_SEGMENT.test(value);
}
function destination(path) {
  if (typeof path !== "string" || !path.split("/").every(validSegment)) throw new Error("Unsafe clipboard destination");
  return path;
}
function validDescriptor(item, index) {
  return item && item.index === index && typeof item.path === "string" &&
    /^(?:[A-Za-z]:\\|\\\\)/.test(item.path) && !/[\x00-\x1f]/.test(item.path) &&
    typeof item.name === "string" && item.name.length > 0 && !/[\\/\x00-\x1f]/.test(item.name) &&
    item.name === item.path.replace(/\\+$/, "").split("\\").at(-1) && typeof item.isDir === "boolean";
}
function json(text) {
  try { return JSON.parse(text); } catch { throw malformed(); }
}
function reply(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw malformed();
  if (typeof value.error === "string" && value.error) {
    throw Object.assign(new Error(value.error), { helperError: true, uncertain: value.uncertain === true });
  }
  return value;
}
function framedRead(stdout) {
  // Cap framing and base64 overhead as well as the decoded metadata itself.
  if (stdout.length > 4 * Math.ceil(MAX_BYTES / 3) + 8192) throw malformed();
  const lines = stdout.trimEnd().split(/\r?\n/);
  const { sequence, kind, count, bytes, chunks } = reply(json(lines[0]));
  if (!validSequence(sequence) || !["files", "image", "empty"].includes(kind) ||
      !Number.isInteger(count) || count < 0 || count > MAX_ITEMS ||
      !Number.isInteger(bytes) || bytes < 0 || bytes > MAX_BYTES ||
      chunks !== Math.ceil(bytes / CHUNK) || lines.length !== chunks + 2 ||
      reply(json(lines[lines.length - 1])).sequence !== sequence) throw malformed();
  if (kind !== "files") {
    if (count !== 0 || bytes !== 0) throw malformed();
    return { sequence, kind };
  }
  if (!count || !bytes) throw malformed();
  const parts = [];
  for (let i = 0; i < chunks; ++i) {
    const { index, data } = reply(json(lines[i + 1]));
    if (index !== i) throw malformed();
    const part = unbase64(data);
    if (part.length !== Math.min(CHUNK, bytes - i * CHUNK)) throw malformed();
    parts.push(part);
  }
  let items;
  try { items = JSON.parse(fromUtf8(parts.join(""))); } catch { throw malformed(); }
  if (!Array.isArray(items) || items.length !== count || !items.every(validDescriptor)) throw malformed();
  return { sequence, kind, items };
}

const PS_HEAD = String.raw`$ErrorActionPreference='Stop'
$utf=[Text.UTF8Encoding]::new($false,$true)
[Console]::OutputEncoding=$utf
function Emit($v){[Console]::WriteLine((ConvertTo-Json -InputObject $v -Depth 15 -Compress))}
`;
const PS_CLIP = String.raw`Add-Type -AssemblyName System.Windows.Forms
Add-Type 'using System.Runtime.InteropServices; public static class ClipSeq { [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber(); }'
function Seq(){ $n=[ClipSeq]::GetClipboardSequenceNumber(); if(!$n){throw 'Windows clipboard sequence is unavailable'}; $n }
function CheckClip {
  if((Seq) -ne $p.sequence){throw 'Windows clipboard changed'}
  if($p.item.kind -eq 'file'){
    $list=[Windows.Forms.Clipboard]::GetFileDropList()
    $ix=[int]$p.item.index
    if($list.Count -gt 128 -or $ix -lt 0 -or $ix -ge $list.Count -or $list[$ix] -cne $p.item.path){throw 'Windows clipboard file list changed'}
    if((Seq) -ne $p.sequence){throw 'Windows clipboard changed'}
  }
}
function LocalDrive($s){
  $s -match '^[a-z]:\\' -and ([IO.DriveInfo]::new($s.Substring(0,3))).DriveType -notin 'Network','Unknown','NoRootDirectory'
}
function WritePng($path){
  $pic=[Windows.Forms.Clipboard]::GetImage()
  if(!$pic){throw 'Windows clipboard no longer contains an image'}
  try {
    $f=[IO.File]::Open($path,'CreateNew','Write','None')
    try {$pic.Save($f,[Drawing.Imaging.ImageFormat]::Png)} finally {$f.Dispose()}
  } finally {$pic.Dispose()}
}
`;
const PS_SEQUENCE = String.raw`if($p.sequence){CheckClip}; Emit @{sequence=(Seq)}`;
const PS_READ = String.raw`$sequence=Seq
$list=[Windows.Forms.Clipboard]::GetFileDropList()
$count=$list.Count
if($count -gt 128){throw 'Windows clipboard contains more than 128 items'}
$kind='empty';$bytes=0;$chunks=0
if($count){
  $kind='files'
  $items=@(for($i=0;$i -lt $count;$i++){
    $s=$list[$i]; $leaf=$s.TrimEnd([char]92).Split([char]92)[-1]
    $dir=$false
    $localWsl=$p.distro -and $s -match '^\\\\(?:wsl\$|wsl\.localhost)\\([^\\]+)(?:\\|$)' -and $Matches[1] -eq $p.distro
    if((LocalDrive $s) -or $localWsl){
      try {$dir=[bool]([IO.File]::GetAttributes($s) -band 16)}catch{$dir=$false}
    }
    @{index=$i;path=$s;name=$leaf;isDir=$dir}
  })
  $raw=$utf.GetBytes((ConvertTo-Json -InputObject $items -Compress))
  $bytes=$raw.Length
  if($bytes -gt 1048576){throw 'Windows clipboard metadata exceeds 1 MiB'}
  $chunks=[int][Math]::Ceiling($bytes/8192)
} else {
  $pic=[Windows.Forms.Clipboard]::GetImage()
  if($pic){$kind='image';$pic.Dispose()}
}
if((Seq) -ne $sequence){throw 'Windows clipboard changed'}
Emit @{sequence=$sequence;kind=$kind;count=$count;bytes=$bytes;chunks=$chunks}
for($i=0;$i -lt $chunks;$i++){
  Emit @{index=$i;data=[Convert]::ToBase64String($raw,$i*8192,[Math]::Min(8192,$bytes-$i*8192))}
}
Emit @{sequence=(Seq)}
`;
// The largest chunk must fit in the Windows process command line. Keep this
// script separate; the chunk itself is base64 once, not nested inside JSON.
const PS_COPY_CHUNK = String.raw`$m=[IO.Path]::Combine([IO.Path]::GetTempPath(),'files-plus-clipboard-'+$p.id+'.manifest')
if([IO.File]::GetAttributes($m) -band [IO.FileAttributes]::ReparsePoint){throw 'Unsafe clipboard manifest'}
$f=[IO.File]::Open($m,'Open','Write','None');try{[void]$f.Seek(0,'End');if($f.Length -gt 1410000){throw 'Clipboard manifest is oversized'};$b=$utf.GetBytes(([string]$p.index+':'+$chunk+[char]10));$f.Write($b,0,$b.Length)}finally{$f.Dispose()};Emit @{ok=$true}`;
const PS_MANIFEST = String.raw`$m=[IO.Path]::Combine([IO.Path]::GetTempPath(),'files-plus-clipboard-'+$p.id+'.manifest')
if($p.action -eq 'copyBegin'){
  $f=[IO.File]::Open($m,'CreateNew','Write','None')
  try {
    try {
      $b=$utf.GetBytes(((ConvertTo-Json -Compress @{id=$p.id;count=$p.count;bytes=$p.bytes;chunks=$p.chunks;started=[DateTime]::UtcNow.Ticks})+[char]10))
      $f.Write($b,0,$b.Length)
    } finally {$f.Dispose()}
  } catch {[IO.File]::Delete($m); throw}
  Emit @{ok=$true}
} elseif($p.action -eq 'copyDiscard'){
  if([IO.File]::Exists($m)){
    if([IO.File]::GetAttributes($m) -band [IO.FileAttributes]::ReparsePoint){throw 'Unsafe clipboard manifest'}
    $f=[IO.StreamReader]::new($m,$utf)
    try { $head=ConvertFrom-Json ($f.ReadLine()); if($head.id -cne $p.id){throw 'Unknown clipboard manifest'} } finally {$f.Dispose()}
    [IO.File]::Delete($m)
  }
  Emit @{ok=$true}
} else {
  if(([IO.FileInfo]::new($m)).Length -gt 1410000 -or ([IO.File]::GetAttributes($m) -band [IO.FileAttributes]::ReparsePoint)){throw 'Invalid clipboard manifest'}
  $rows=[IO.File]::ReadAllLines($m,$utf)
  $head=ConvertFrom-Json $rows[0]
  if($head.id -cne $p.id -or $head.count -ne $p.count -or $head.bytes -ne $p.bytes -or $head.chunks -ne $p.chunks -or
     $head.count -lt 1 -or $head.count -gt 128 -or $head.bytes -lt 1 -or $head.bytes -gt 1048576 -or
     $head.chunks -ne [Math]::Ceiling($head.bytes/8192) -or $rows.Length -ne ($head.chunks+1)){throw 'Incomplete clipboard manifest'}
  $buffer=[IO.MemoryStream]::new()
  try {
    for($i=0;$i -lt $head.chunks;$i++){
      $pieces=$rows[$i+1].Split([char]58,2)
      if($pieces.Length -ne 2 -or $pieces[0] -cne [string]$i){throw 'Clipboard manifest chunks are out of order'}
      $b=[Convert]::FromBase64String($pieces[1])
      if($b.Length -ne [Math]::Min(8192,$head.bytes-8192*$i)){throw 'Incomplete clipboard manifest chunk'}
      $buffer.Write($b,0,$b.Length)
    }
    if($buffer.Length -ne $head.bytes){throw 'Incomplete clipboard manifest data'}
    $text=$utf.GetString($buffer.ToArray())
    if(!$text.StartsWith('[') -or !$text.EndsWith(']')){throw 'Invalid clipboard manifest data'}
    $paths=(ConvertFrom-Json ('{"paths":'+$text+'}')).paths
    if($paths.Count -ne $head.count){throw 'Incomplete clipboard manifest paths'}
    $files=[Collections.Specialized.StringCollection]::new()
    foreach($s in $paths){
      if($s -isnot [string] -or $s -notmatch '^(?:[a-z]:\\|\\\\(?:wsl\$|wsl\.localhost)\\[^\\]+(?:\\|$))' -or $s -match '[\x00-\x1f]'){throw 'Clipboard path is not an absolute local path'}
      if($s -match '^[a-z]:\\' -and !(LocalDrive $s)){throw 'Clipboard copy requires a local Windows drive'}
      [void]$files.Add($s)
    }
    if(([DateTime]::UtcNow.Ticks-[long]$head.started) -gt 300000000 -or [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $p.deadline){throw 'Windows clipboard metadata timed out'}
    [Windows.Forms.Clipboard]::SetFileDropList($files)
    Emit @{ok=$true}
  } finally {$buffer.Dispose()}
}
`;
const PS_IMAGE = String.raw`$m=[IO.Path]::Combine([IO.Path]::GetTempPath(),'files-plus-image-'+$p.id+'.png')
if($p.action -eq 'imageDiscard'){
  if([IO.File]::Exists($m)){
    if([IO.File]::GetAttributes($m) -band [IO.FileAttributes]::ReparsePoint){throw 'Unsafe clipboard image temporary path'}
    [IO.File]::Delete($m)
  }
  Emit @{ok=$true}
} else {
  CheckClip
  if([IO.File]::Exists($m) -or [IO.Directory]::Exists($m)){throw 'Clipboard image temporary path is already in use'}
  try {WritePng $m; CheckClip; Emit @{path=$m}}
  catch {if([IO.File]::Exists($m)){[IO.File]::Delete($m)}; throw}
}
`;

// Windows identities come from a no-follow handle, not a path's spelling or
// timestamp. Every directory component, including the volume root, is checked.
export const WINDOWS_FILE_ID = String.raw`Add-Type @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class ClipFs {
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint attr; public System.Runtime.InteropServices.ComTypes.FILETIME a,b,c; public uint vol,sh,sl,links,ih,il; }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr x,uint d,uint f,IntPtr t);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern uint GetFileAttributes(string p);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool CreateDirectory(string p,IntPtr a);
 public static string Id(string p) { using(var h=CreateFile(p,0,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero)) {
  Info i; if(h.IsInvalid || !GetFileInformationByHandle(h,out i) || (i.attr&1024)!=0 || (i.ih==0 && i.il==0)) throw new System.IO.IOException("Unverified filesystem identity: "+p);
  return i.vol.ToString("x8")+":"+i.ih.ToString("x8")+i.il.ToString("x8");
 } }
}
'@
`;
const PS_FS = WINDOWS_FILE_ID + String.raw`function Attr($s){
 $a=[ClipFs]::GetFileAttributes($s);$e=[Runtime.InteropServices.Marshal]::GetLastWin32Error()
 if($a -eq [uint32]::MaxValue){if($e -in 2,3){return -1};throw "Cannot access $s (Windows error $e)"}
 if($a -band 1024){throw "Reparse point is not allowed: $s"}; [long]$a
}
function Seg($s){
 if(!$s -or $s -match '${UNSAFE_SEGMENT}'){throw "Unsafe clipboard path component: $s"}; $s
}
function Native($s){
 if($s -notmatch '^[a-z]:\\'){throw "Not an absolute Windows drive path: $s"}
 if(([IO.DriveInfo]::new($s.Substring(0,3))).DriveType -in 'Network','Unknown','NoRootDirectory'){throw "Not a local Windows drive: $s"}
 if($s.Length -eq 3){return $s}; foreach($part in $s.Substring(3).TrimEnd([char]92).Split([char]92)){[void](Seg $part)}
 $s.TrimEnd([char]92)
}
function Chain($s){
 $s=Native $s; $anchor=$s.Substring(0,3)
 if((Attr $anchor) -lt 0){throw "Missing drive: $anchor"}; [ClipFs]::Id($anchor)
 if($s.Length -eq 3){return}
 foreach($part in $s.Substring(3).Split([char]92)){
  $anchor=[IO.Path]::Combine($anchor,$part); $a=Attr $anchor
  if($a -lt 0 -or !($a -band 16)){throw "Missing directory: $anchor"}; [ClipFs]::Id($anchor)
 }
}
function Same($a,$b){ if(($a -join '|') -cne ($b -join '|')){throw 'Clipboard ancestor identity changed'} }
function NewDir($d){if(![ClipFs]::CreateDirectory($d,[IntPtr]::Zero)){throw "Cannot reserve directory: $d"}}
function Tree($s,$d,$mode){
 $a=Attr $s; if($a -lt 0){throw "Entry disappeared: $s"}
 $ident=$null
 if($s -match '^[a-z]:\\'){$ident=[ClipFs]::Id($s)}
 if($mode -eq 'hash'){
   $b=$utf.GetBytes($s+[char]0+$ident+[char]0);$hashStream.Write($b,0,$b.Length)
 }
 if($a -band 16){
   if($mode -eq 'copy'){NewDir $d}
   if($mode -eq 'hash'){
     $kids=[IO.Directory]::GetFileSystemEntries($s);[Array]::Sort($kids,[StringComparer]::Ordinal)
   }else{$kids=[IO.Directory]::EnumerateFileSystemEntries($s)}
   foreach($k in $kids){
     if($ident -and [ClipFs]::Id($s) -cne $ident){throw 'Source directory changed'}
     $leaf=Seg ([IO.Path]::GetFileName($k));$to=$null
     if($mode -eq 'copy'){$to=[IO.Path]::Combine($d,$leaf)}
     Tree $k $to $mode
   }
   if($ident -and [ClipFs]::Id($s) -cne $ident){throw 'Source directory changed'}
   if($mode -eq 'delete'){[IO.Directory]::Delete($s,$false)}
 } elseif($mode -eq 'copy'){
   [IO.File]::Copy($s,$d,$false)
   if($ident -and [ClipFs]::Id($s) -cne $ident){throw 'Source file changed'}
 } elseif($mode -eq 'delete'){[IO.File]::Delete($s)}
}
`;
const PS_SOURCE_GUARD = String.raw`$s=Native $p.source
$hash=[Security.Cryptography.SHA256]::Create()
$hashStream=[Security.Cryptography.CryptoStream]::new([IO.Stream]::Null,$hash,[Security.Cryptography.CryptoStreamMode]::Write)
try {
 $parent=[IO.Path]::GetDirectoryName($s); $before=@()
 if($parent){$before=@(Chain $parent)}
 $b=$utf.GetBytes(($before -join '|')+[char]0);$hashStream.Write($b,0,$b.Length)
 Tree $s $null 'hash'
 if($parent){Same $before @(Chain $parent)}
 $hashStream.FlushFinalBlock(); Emit @{identity=[Convert]::ToBase64String($hash.Hash)}
} finally {$hashStream.Dispose();$hash.Dispose()}
`;
const PS_COORDINATES = String.raw`$root=Native $p.root
$dest=$root
foreach($part in $p.path.Split('/')){$dest=[IO.Path]::Combine($dest,(Seg $part))}
$parent=[IO.Path]::GetDirectoryName($dest)
$stage=[IO.Path]::Combine($parent,'.files-plus-stage-'+$p.id)
$obj=[IO.Path]::Combine($stage,'object')
$record=[IO.Path]::Combine($stage,'receipt.json')
$anchors=@(Chain $parent)
`;
const PS_STAGE = String.raw`CheckClip
if((Attr $dest) -ge 0){throw "Clipboard destination already exists: $dest"}
$source=$null; $sourceId=$null; $sourceParent=$null; $sourceAnchors=@()
if($p.item.kind -eq 'file'){
 $source=$p.item.path.TrimEnd([char]92)
 if($p.linuxSource){
  if($source -notmatch '^\\\\(?:wsl\$|wsl\.localhost)\\[^\\]+\\[^\\]+'){throw 'Unverified WSL source path'}
 }else{
  $source=Native $p.item.path; $sourceParent=[IO.Path]::GetDirectoryName($source)
  if($sourceParent){$sourceAnchors=@(Chain $sourceParent)}
  $sourceId=[ClipFs]::Id($source)
  if($anchors -contains $sourceId){throw 'Cannot copy a folder into itself'}
 }
 $a=Attr $source
 if($a -lt 0 -or [bool]($a -band 16) -ne $p.item.isDir){throw 'Clipboard item disappeared or changed type'}
}
NewDir $stage
$stageId=$null
try {
 $stageId=[ClipFs]::Id($stage)
 Same $anchors @(Chain $parent)
 if($p.item.kind -eq 'image'){WritePng $obj}else{Tree $source $obj 'copy'}
 if($sourceParent){Same $sourceAnchors @(Chain $sourceParent)}
 if($sourceId -and [ClipFs]::Id($source) -cne $sourceId){throw 'Clipboard source identity changed'}
 CheckClip
 Same $anchors @(Chain $parent)
 if([ClipFs]::Id($stage) -cne $stageId){throw 'Clipboard stage identity changed'}
 $r=@{id=$p.id;root=$p.root;path=$p.path;sequence=$p.sequence;item=$p.item;identities=@{stage=$stageId;object=[ClipFs]::Id($obj);ancestors=$anchors;source=$sourceId;sourceAncestors=$sourceAnchors}}
 $f=[IO.File]::Open($record,'CreateNew','Write','None')
 try {$b=$utf.GetBytes((ConvertTo-Json -InputObject $r -Compress -Depth 12));$f.Write($b,0,$b.Length)} finally {$f.Dispose()}
 Emit $r
}catch{
 $why=$_.Exception.Message
 try {
  Same $anchors @(Chain $parent)
  if(!$stageId -or [ClipFs]::Id($stage) -cne $stageId){throw 'Clipboard stage identity changed'}
  Tree $stage $null 'verify';Tree $stage $null 'delete'
 }catch{Emit @{error=($why+'; could not verify cleanup for '+$p.path);uncertain=$true};return}
 throw $why
}
`;
const PS_EXISTING = String.raw`if((Attr $stage) -lt 0){
 if($p.action -eq 'inspect'){Emit @{state='missing'};return}
 throw 'Clipboard stage is missing'
}
if((Attr $record) -lt 0 -or ([IO.FileInfo]::new($record)).Length -gt 1048576){throw 'Clipboard stage receipt is missing or invalid'}
$r=ConvertFrom-Json ([IO.File]::ReadAllText($record,$utf));$i=$r.identities
if($r.id -cne $p.id -or $r.root -cne $p.root -or $r.path -cne $p.path -or [ClipFs]::Id($stage) -cne $i.stage -or
   ($p.expected.stage -and $p.expected.stage -cne $i.stage) -or ($p.expected.object -and $p.expected.object -cne $i.object)){throw 'Clipboard stage ownership changed'}
Same $anchors $i.ancestors
$state='uncertain'
if((Attr $obj) -ge 0){if([ClipFs]::Id($obj) -ceq $i.object){$state='staged'}}
elseif((Attr $dest) -ge 0 -and [ClipFs]::Id($dest) -ceq $i.object){$state='committed'}
if($p.action -eq 'inspect'){Emit @{state=$state;receipt=$r};return}
if($state -eq 'uncertain'){Emit @{error='Clipboard stage ownership could not be verified';uncertain=$true};return}
if($p.action -eq 'discard'){
 Tree $stage $null 'verify'
 Same $anchors @(Chain $parent)
 if([ClipFs]::Id($stage) -cne $i.stage){throw 'Clipboard stage identity changed'}
 Tree $stage $null 'delete'; Emit @{ok=$true}; return
}
if($state -eq 'committed'){Emit @{committed=$true};return}
if($p.sequence -ne $r.sequence){throw 'Windows clipboard changed'}
Tree $obj $null 'verify'
$p | Add-Member -NotePropertyName item -NotePropertyValue $r.item -Force
CheckClip
if($i.source){
 $source=Native $r.item.path; $sourceParent=[IO.Path]::GetDirectoryName($source)
 if($sourceParent){Same $i.sourceAncestors @(Chain $sourceParent)}
 if([ClipFs]::Id($source) -cne $i.source){throw 'Clipboard source identity changed'}
}
Same $anchors @(Chain $parent)
if([ClipFs]::Id($stage) -cne $i.stage -or [ClipFs]::Id($obj) -cne $i.object){throw 'Clipboard stage identity changed'}
$a=Attr $obj
if($a -lt 0){throw 'Clipboard stage disappeared'}
if($a -band 16){[IO.Directory]::Move($obj,$dest)}else{[IO.File]::Move($obj,$dest)}
Emit @{committed=$true}
`;

// Linux paths are only accepted for the invoking WSL distribution. dir_fd +
// O_NOFOLLOW anchors operations to the verified directories even if renamed.
const PY_FS = String.raw`import base64, contextlib, ctypes, functools, hashlib, json, os, re, shutil, stat, subprocess, sys

p = json.loads(base64.b64decode(sys.argv[1], validate=True))
DF = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
RF = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
WF = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
unc = re.compile(r'^\\\\(?:wsl\$|wsl\.localhost)\\([^\\]+)(?:\\(.*))?$', re.I)
drive = re.compile(r'^[A-Za-z]:\\')


def linux(s, drive_ok=False):
    match = unc.fullmatch(s)
    if match:
        if active_distro().casefold() != match[1].casefold():
            raise ValueError('Clipboard path is outside the active WSL distribution')
        parts = match[2].split('\\') if match[2] else []
    elif drive_ok and drive.match(s):
        out = subprocess.check_output(['wslpath', '-u', '--', s], timeout=10).decode('utf-8').rstrip('\r\n')
        if not out.startswith('/'):
            raise ValueError('Windows drive path is not mounted in WSL')
        parts = out.split('/')[1:] if out != '/' else []
    else:
        raise ValueError('Clipboard path is not an accepted local WSL path')
    if any(not x or x.casefold() in ('.', '..', '.git') or '/' in x or '\x00' in x for x in parts):
        raise ValueError('Unsafe clipboard path component')
    return parts


def ident(st):
    if not st.st_ino or not (stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode)):
        raise ValueError('Clipboard path has no safe filesystem identity')
    return [str(st.st_dev), str(st.st_ino)]


@functools.lru_cache(maxsize=1)
def active_distro():
    distro = os.environ.get('WSL_DISTRO_NAME')
    if distro:
        return distro
    root = subprocess.check_output(['wslpath', '-w', '--', '/'], timeout=10).decode('utf-8').rstrip('\r\n')
    match = unc.fullmatch(root)
    if not match or match[2]:
        raise ValueError('The active WSL distribution could not be verified')
    return match[1]


@functools.lru_cache(maxsize=1)
def drive_devices():
    found = set()
    with open('/proc/self/mountinfo', encoding='utf-8', errors='surrogateescape') as stream:
        for line in stream:
            pre, post = line.split(' - ', 1)
            fs, _, opts = post.rstrip('\n').split(' ', 2)
            if fs == 'drvfs' or (fs == '9p' and ('aname=drvfs' in opts or 'aname=drvfs' in pre)):
                major, minor = map(int, pre.split()[2].split(':'))
                found.add(os.makedev(major, minor))
    return found


def linux_identity(st):
    if st.st_dev in drive_devices():
        raise ValueError('Use the Windows drive path instead of a WSL alias for this entry')
    return ident(st)


def lstat(fd, name):
    return os.stat(name, dir_fd=fd, follow_symlinks=False)


def exists(fd, name):
    try:
        return lstat(fd, name)
    except FileNotFoundError:
        return None


@contextlib.contextmanager
def chain(parts, drive_ok=False):
    identity = ident if drive_ok else linux_identity
    fd = os.open('/', DF)
    try:
        ids = [identity(os.fstat(fd))]
        for name in parts:
            before = identity(lstat(fd, name))
            child = os.open(name, DF, dir_fd=fd)
            os.close(fd)
            fd = child
            if identity(os.fstat(fd)) != before:
                raise ValueError('Clipboard ancestor identity changed')
            ids.append(before)
        yield fd, ids
    finally:
        os.close(fd)


def same_chain(parts, ids, drive_ok=False):
    with chain(parts, drive_ok) as (_, now):
        if ids != now:
            raise ValueError('Clipboard ancestor identity changed')


def mount_id(fd):
    with open('/proc/self/fdinfo/' + str(fd), encoding='ascii') as stream:
        for line in stream:
            if line.startswith('mnt_id:'):
                return int(line.split()[1])
    raise ValueError('Clipboard filesystem mount could not be verified')


def name_ok(name):
    return bool(name and not re.search(r'${UNSAFE_SEGMENT}', name, re.I))


def walk(fd, name, mode, dst=None, leaf=None, digest=None, drive_ok=False, ancestors=()):
    info = lstat(fd, name)
    old = (ident if drive_ok else linux_identity)(info)
    if digest is not None:
        digest.update(json.dumps([name, old], ensure_ascii=True, separators=(',', ':')).encode() + b'\0')
    if stat.S_ISDIR(info.st_mode):
        if old in ancestors:
            raise ValueError('Clipboard source contains a directory alias cycle')
        child = os.open(name, DF, dir_fd=fd)
        try:
            if ident(os.fstat(child)) != old:
                raise ValueError('Clipboard directory identity changed')
            if mount_id(child) != mount_id(fd):
                raise ValueError('Clipboard source or stage crosses a directory mount')
            with contextlib.ExitStack() as opened:
                out = None
                if mode == 'copy':
                    os.mkdir(leaf, dir_fd=dst)
                    out = os.open(leaf, DF, dir_fd=dst)
                    opened.callback(os.close, out)
                nodes = opened.enter_context(os.scandir(child))
                items = (entry.name for entry in nodes)
                if digest is not None:
                    items = iter(sorted(items))
                for item in items:
                    if not name_ok(item):
                        raise ValueError('Unsafe clipboard entry: ' + item)
                    walk(child, item, mode, out, item, digest, drive_ok, (*ancestors, old))
        finally:
            os.close(child)
        if ident(lstat(fd, name)) != old:
            raise ValueError('Clipboard directory identity changed')
        if mode == 'delete':
            os.rmdir(name, dir_fd=fd)
    elif mode == 'copy':
        with os.fdopen(os.open(name, RF, dir_fd=fd), 'rb') as source:
            if ident(os.fstat(source.fileno())) != old:
                raise ValueError('Clipboard file identity changed')
            with os.fdopen(os.open(leaf, WF, 0o666, dir_fd=dst), 'wb') as target:
                shutil.copyfileobj(source, target)
        if ident(lstat(fd, name)) != old:
            raise ValueError('Clipboard file identity changed')
    elif mode == 'delete':
        if ident(lstat(fd, name)) != old:
            raise ValueError('Clipboard file identity changed')
        os.unlink(name, dir_fd=fd)


def source_guard():
    parts = linux(p['source'])
    if not parts:
        raise ValueError('Cannot copy a WSL distribution root to a Windows drive')
    d = hashlib.sha256()
    with chain(parts[:-1]) as (fd, ids):
        d.update(json.dumps(ids).encode() + b'\0')
        walk(fd, parts[-1], 'verify', digest=d)
        same_chain(parts[:-1], ids)
    return {'identity': d.hexdigest()}


def clipboard_check():
    command = ['powershell.exe', '-STA', '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-EncodedCommand', p['sequenceCommand']]
    checked = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, check=True)
    answer = json.loads(checked.stdout.decode('utf-8'))
    if answer.get('sequence') != p['sequence']:
        raise ValueError(answer.get('error', 'Windows clipboard changed'))


def reserve(parent, name):
    os.mkdir(name, 0o700, dir_fd=parent)
    return os.open(name, DF, dir_fd=parent)


def stage_entry(parent_parts, parent, ids, leaf, stage_name):
    if exists(parent, leaf) is not None:
        raise FileExistsError('Clipboard destination already exists')
    stage_fd = reserve(parent, stage_name)
    try:
        stage_id = ident(os.fstat(stage_fd))
        try:
            drive_ok = bool(p.get('driveSource') or p.get('imagePath'))
            src = linux(p.get('imagePath', p['item'].get('path')), drive_ok)
            # A distribution root encloses any Linux destination in that distro.
            if not src:
                raise ValueError('Cannot copy a folder into itself')
            with chain(src[:-1], drive_ok) as (sp, sp_ids):
                info = lstat(sp, src[-1]); source_id = (ident if drive_ok else linux_identity)(info)
                if source_id in ids:
                    raise ValueError('Cannot copy a folder into itself')
                if stat.S_ISDIR(info.st_mode) != p['item'].get('isDir', False):
                    raise ValueError('Clipboard item disappeared or changed type')
                walk(sp, src[-1], 'copy', stage_fd, 'object', drive_ok=drive_ok)
                same_chain(src[:-1], sp_ids, drive_ok)
                if ident(lstat(sp, src[-1])) != source_id:
                    raise ValueError('Clipboard source identity changed')
            same_chain(parent_parts, ids)
            if ident(lstat(parent, stage_name)) != stage_id:
                raise ValueError('Clipboard stage identity changed')
            object_id = ident(lstat(stage_fd, 'object'))
            r = dict(id=p['id'], root=p['root'], path=p['path'], sequence=p['sequence'], item=p['item'], identities=dict(
                ancestors=ids, stage=stage_id, object=object_id, source=source_id, sourceAncestors=sp_ids))
            with os.fdopen(os.open('receipt.json', WF, 0o600, dir_fd=stage_fd), 'w', encoding='utf-8') as stream:
                json.dump(r, stream, ensure_ascii=True, separators=(',', ':'))
            return r
        except Exception as error:
            try:
                same_chain(parent_parts, ids)
                if ident(lstat(parent, stage_name)) != stage_id:
                    raise ValueError('Clipboard stage identity changed')
                walk(parent, stage_name, 'verify')
                walk(parent, stage_name, 'delete')
            except Exception:
                return {'error': str(error) + '; could not verify cleanup for ' + p['path'], 'uncertain': True}
            raise
    finally:
        os.close(stage_fd)


def existing(parent_parts, parent, ids, leaf, stage_name):
    info = exists(parent, stage_name)
    if info is None:
        if p['action'] == 'inspect':
            return {'state': 'missing'}
        raise FileNotFoundError('Clipboard stage is missing')
    stage_fd = os.open(stage_name, DF, dir_fd=parent)
    try:
        with os.fdopen(os.open('receipt.json', RF, dir_fd=stage_fd), 'rb') as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise ValueError('Clipboard stage receipt is invalid')
            raw = stream.read(1048577)
        if len(raw) > 1048576:
            raise ValueError('Clipboard stage receipt is invalid')
        r = json.loads(raw)
        i = r['identities']
        expected = p.get('expected', {})
        if any(p[key] != r[key] for key in ('id', 'root', 'path')) or i['ancestors'] != ids or i['stage'] != ident(info) or i['stage'] != ident(os.fstat(stage_fd)) or any(v != i[k] for k, v in expected.items()):
            raise ValueError('Clipboard stage ownership changed')
        obj = exists(stage_fd, 'object')
        end = None if obj is not None else exists(parent, leaf)
        state = 'uncertain'
        if obj is not None and ident(obj) == i['object']:
            state = 'staged'
        elif end is not None and ident(end) == i['object']:
            state = 'committed'
        if p['action'] == 'inspect':
            return dict(state=state, receipt=r)
        if state == 'uncertain':
            return {'error': 'Clipboard stage ownership could not be verified', 'uncertain': True}
        if p['action'] == 'discard':
            walk(parent, stage_name, 'verify')
            same_chain(parent_parts, ids)
            if ident(lstat(parent, stage_name)) != i['stage']:
                raise ValueError('Clipboard stage identity changed')
            walk(parent, stage_name, 'delete')
            return {'ok': True}
        if state == 'committed':
            return {'committed': True}
        if p['sequence'] != r['sequence']:
            raise ValueError('Windows clipboard changed')
        walk(stage_fd, 'object', 'verify')
        clipboard_check()
        if r['item']['kind'] == 'file':
            source = r['item']['path']
            drive_ok = bool(drive.match(source))
            src = linux(source, drive_ok)
            with chain(src[:-1], drive_ok) as (sp, source_ids):
                if source_ids != i['sourceAncestors'] or ident(lstat(sp, src[-1])) != i['source']:
                    raise ValueError('Clipboard source identity changed')
        same_chain(parent_parts, ids)
        if ident(lstat(parent, stage_name)) != i['stage'] or ident(lstat(stage_fd, 'object')) != i['object']:
            raise ValueError('Clipboard stage identity changed')
        move = ctypes.CDLL(None, use_errno=True).renameat2
        move.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        if move(stage_fd, b'object', parent, os.fsencode(leaf), 1) != 0:
            code = ctypes.get_errno()
            raise OSError(code, os.strerror(code), leaf)
        return {'committed': True}
    finally:
        os.close(stage_fd)


def run():
    if p['action'] == 'sourceGuard':
        return source_guard()
    parts = p['path'].split('/')
    if not all(map(name_ok, parts)):
        raise ValueError('Unsafe clipboard destination')
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', p['id']):
        raise ValueError('Invalid clipboard stage ID')
    parent_parts = linux(p['root']) + parts[:-1]
    stage_name = '.files-plus-stage-' + p['id']
    with chain(parent_parts) as (parent, ids):
        method = stage_entry if p['action'] == 'stage' else existing
        return method(parent_parts, parent, ids, parts[-1], stage_name)


try:
    print(json.dumps(run(), ensure_ascii=True, separators=(',', ':')))
except Exception as error:
    print(json.dumps({'error': str(error)}, ensure_ascii=True, separators=(',', ':')))
`;

function psSource(payload, script, chunk) {
  return `${PS_HEAD}$payload = '${base64(utf8(JSON.stringify(payload)))}'\n` +
    (chunk === undefined ? "" : `$chunk = '${base64(chunk)}'\n`) +
    "$p=ConvertFrom-Json ($utf.GetString([Convert]::FromBase64String($payload)))\n" +
    `try {\n${script}\n} catch {Emit @{error=$_.Exception.Message}}`;
}
const FLAGS = ["-STA", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-EncodedCommand"];
function scriptFor(action) {
  switch (action) {
    case "sequence": return PS_CLIP + PS_SEQUENCE;
    case "read": return PS_CLIP + PS_READ;
    case "copyChunk": return PS_COPY_CHUNK;
    case "copyBegin": case "copyDiscard": return PS_MANIFEST;
    case "copy": return PS_CLIP + PS_MANIFEST;
    case "image": case "imageDiscard": return PS_CLIP + PS_IMAGE;
    case "sourceGuard": return PS_FS + PS_SOURCE_GUARD;
    case "stage": return PS_CLIP + PS_FS + PS_COORDINATES + PS_STAGE;
    case "commit": return PS_CLIP + PS_FS + PS_COORDINATES + PS_EXISTING;
    case "inspect": case "discard": return PS_FS + PS_COORDINATES + PS_EXISTING;
    default: throw new Error("Unknown clipboard helper action");
  }
}
function output(result, fallback) {
  if (result?.code !== 0 || typeof result.stdout !== "string") throw new Error(result?.stderr?.trim() || fallback);
  return result.stdout;
}
function remaining(deadline) {
  const ms = deadline - Date.now();
  if (ms <= 0) throw new Error("Windows clipboard metadata timed out");
  return ms;
}
function makeRunner(exec, wsl) {
  const shell = wsl ? "powershell.exe" : "powershell";
  const windows = async (action, payload = {}, { deadline = Date.now() + METADATA_MS, timeout, chunk } = {}) => {
    const command = encodedCommand(psSource({ action, ...payload }, scriptFor(action), chunk));
    const result = await exec(shell, [...FLAGS, command], { timeout: timeout ?? remaining(deadline) });
    if (timeout === undefined) remaining(deadline);
    const stdout = output(result, "Windows clipboard helper did not respond");
    return action === "read" ? framedRead(stdout) : reply(json(stdout));
  };
  const linux = async (action, payload = {}, { timeout = FILE_MS } = {}) => {
    const result = await exec("python3", ["-c", PY_FS, base64(utf8(JSON.stringify({ action, ...payload })))], { timeout });
    return reply(json(output(result, "WSL clipboard filesystem helper did not respond")));
  };
  async function fromWsl(path, deadline) {
    const r = await exec("wslpath", ["-w", "--", path], { timeout: remaining(deadline) });
    remaining(deadline);
    return output(r, "Could not translate WSL clipboard path").replace(/\r?\n$/, "");
  }
  let distro;
  function activeDistro(deadline) {
    distro ??= fromWsl("/", deadline).then((path) => {
      const unc = WSL_UNC.exec(path);
      if (!unc || unc[0].length !== path.length || /[\x00-\x1f]/.test(path)) {
        throw new Error("The active WSL distribution could not be verified");
      }
      return unc[1];
    });
    return distro;
  }
  async function windowsPath(path, deadline) {
    if (typeof path !== "string") throw new Error("Clipboard path must be absolute");
    const translated = wsl && path.startsWith("/");
    if (translated) path = await fromWsl(path, deadline);
    path = toWindowsPath(path);
    const unc = wsl && WSL_UNC.exec(path);
    if ((!DRIVE.test(path) && !unc) || /[\x00-\x1f]/.test(path)) {
      throw new Error("Clipboard path is not an absolute local Windows or active WSL path");
    }
    if (unc && !translated && unc[1].toLowerCase() !== (await activeDistro(deadline)).toLowerCase()) {
      throw new Error("Clipboard path is outside the active WSL distribution");
    }
    const part = path.slice(unc ? unc[0].length : 3);
    if (part && !part.split("\\").every(validSegment)) throw new Error("Unsafe clipboard path");
    return path;
  }
  return { windows, linux, windowsPath, activeDistro, wsl };
}
function temporaryId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
function ok(value) { if (value.ok !== true) throw malformed(); }

async function copyClipboard({ root, paths, current }, runner) {
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_ITEMS) throw new Error("Windows clipboard supports 1–128 paths per copy");
  const deadline = Date.now() + METADATA_MS;
  checkCurrent(current);
  const winRoot = await runner.windowsPath(root, deadline);
  const converted = [];
  const unixRoot = runner.wsl && root.startsWith("/") ? root.replace(/\/+$/, "") + "/" : null;
  // Preserve order, while bounding encoded metadata before creating the manifest.
  let size = 2;
  for (const path of paths) {
    checkCurrent(current);
    let value;
    if (unixRoot && typeof path === "string" && path.startsWith(unixRoot)) {
      const relative = path.slice(unixRoot.length).split("/");
      if (!relative.every(validSegment)) throw new Error("Unsafe clipboard copy path");
      value = winRoot.replace(/\\$/, "") + "\\" + relative.join("\\");
    } else {
      value = await runner.windowsPath(path, deadline);
    }
    if (!underRoot(winRoot, value)) throw new Error("Clipboard copy path is outside the workspace");
    const fragment = utf8(JSON.stringify(value));
    size += fragment.length + (converted.length ? 1 : 0);
    if (size > MAX_BYTES) throw new Error("Windows clipboard metadata exceeds 1 MiB");
    converted.push(fragment);
  }
  const bytes = "[" + converted.join(",") + "]";
  const frame = { id: temporaryId(), count: converted.length, bytes: size, chunks: Math.ceil(size / CHUNK) };
  let manifest = false, problem, cleanupWarning;
  try {
    checkCurrent(current);
    try {
      ok(await runner.windows("copyBegin", frame, { deadline }));
      manifest = true;
    } catch (error) {
      manifest = !error.helperError;
      throw error;
    }
    for (let i = 0; i < frame.chunks; ++i) {
      checkCurrent(current);
      ok(await runner.windows("copyChunk", { id: frame.id, index: i }, { deadline, chunk: bytes.slice(i * CHUNK, (i + 1) * CHUNK) }));
    }
    checkCurrent(current);
    ok(await runner.windows("copy", { ...frame, deadline }, { deadline }));
  } catch (error) {
    problem = error;
  } finally {
    if (manifest) {
      try { ok(await runner.windows("copyDiscard", { id: frame.id })); }
      catch (error) { cleanupWarning = `Export manifest ${frame.id}: ${error.message}`; }
    }
  }
  if (problem) {
    if (cleanupWarning) throw new Error(`${problem.message ?? problem}; cleanup failed: ${cleanupWarning}`, { cause: problem });
    throw problem;
  }
  return cleanupWarning ? { ok: true, cleanupWarning } : { ok: true };
}
function pathKey(path) {
  const unc = WSL_UNC.exec(path);
  return unc ? `\\\\wsl.localhost\\${unc[1].toLowerCase()}\\${path.slice(unc[0].length)}` : path.toLowerCase();
}
function underRoot(root, path) {
  const key = pathKey(root).replace(/\\$/, ""), candidate = pathKey(path);
  return candidate.startsWith(key + "\\") && candidate.slice(key.length + 1).split("\\").every(validSegment);
}
function coords({ id, root, path }) {
  if (typeof id !== "string" || !ID.test(id)) throw new Error("Invalid clipboard stage ID");
  return { id, root, path: destination(path) };
}
function stageReply(value, wire) {
  if (value.id !== wire.id || value.root !== wire.root || value.path !== wire.path ||
      !value.identities || typeof value.identities !== "object" || Array.isArray(value.identities) ||
      !validIdentity(value.identities.stage) ||
      !validIdentity(value.identities.object)) throw malformed();
  return value.identities;
}
function validIdentity(value) {
  return typeof value === "string" ? value.length > 0 :
    Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === "string" && /^[0-9]+$/.test(part));
}
function expectedIds(identities) {
  const expected = {};
  if (identities?.stage !== undefined) expected.stage = identities.stage;
  if (identities?.object !== undefined) expected.object = identities.object;
  return expected;
}
function fsRoute(runner, root) {
  return WSL_UNC.test(root) ? runner.linux : runner.windows;
}
async function inspect(fs, wire) {
  try { return await fs("inspect", wire); } catch (error) { throw uncertain(wire.path, error); }
}
async function cleanStage(fs, wire) {
  try { ok(await fs("discard", wire, { timeout: FILE_MS })); }
  catch (error) { throw uncertain(wire.path, error); }
}
async function checkSequence(runner, sequence, item) {
  const result = await runner.windows("sequence", { sequence, item });
  if (result.sequence !== sequence) throw new Error("Windows clipboard changed");
}
async function guardSource(guard, path) {
  const { identity } = await guard("sourceGuard", { source: path }, { timeout: FILE_MS });
  if (typeof identity !== "string" || !identity) throw malformed();
  return identity;
}

async function stageClipboard(input, runner) {
  const { item, sequence, current } = input;
  if (!validSequence(sequence) || !item || (item.kind !== "image" &&
      (item.kind !== "file" || !Number.isInteger(item.index) || item.index < 0 || item.index >= MAX_ITEMS || !validDescriptor(item, item.index)))) throw malformed();
  const wire = coords(input);
  checkCurrent(current);
  wire.root = await runner.windowsPath(input.root, Date.now() + METADATA_MS);
  const fs = fsRoute(runner, wire.root);
  const linuxRoot = fs === runner.linux;
  const driveSource = item.kind === "file" && DRIVE.test(item.path);
  const linuxSource = item.kind === "file" && WSL_UNC.test(item.path);
  if (item.kind === "file" && !driveSource && !(runner.wsl && linuxSource)) throw new Error("Clipboard source is outside local Windows drives and the active WSL distribution");
  const guard = linuxRoot && driveSource ? runner.windows : !linuxRoot && linuxSource ? runner.linux : null;
  let imageId, imagePath, identity, retained;
  try {
    if (linuxRoot || guard) await checkSequence(runner, sequence, item);
    if (guard) identity = await guardSource(guard, item.path);
    if (linuxRoot && item.kind === "image") {
      const id = temporaryId();
      try {
        ({ path: imagePath } = await runner.windows("image", { id, sequence, item }, { timeout: FILE_MS }));
        imageId = id;
        if (typeof imagePath !== "string" || !DRIVE.test(imagePath)) throw malformed();
      } catch (error) {
        if (!error.helperError) imageId = id;
        throw error;
      }
    }
    checkCurrent(current);
    let identities;
    try {
      identities = stageReply(await fs("stage", { ...wire, sequence, item, linuxSource, driveSource, imagePath }, { timeout: FILE_MS }), wire);
    } catch (error) {
      if (error.helperError && !error.uncertain) throw error;
      const recovered = await inspect(fs, wire);
      if (recovered.state !== "staged") throw uncertain(wire.path, error);
      try { identities = stageReply(recovered.receipt ?? {}, wire); }
      catch (invalid) { throw uncertain(wire.path, invalid); }
    }
    try {
      if (guard && identity !== await guardSource(guard, item.path)) throw new Error("Clipboard source identity changed");
      if (linuxRoot || guard) await checkSequence(runner, sequence, item);
      checkCurrent(current);
    } catch (error) {
      await cleanStage(fs, { ...wire, expected: expectedIds(identities) });
      throw error;
    }
    retained = { id: wire.id, root: input.root, path: wire.path, sequence, item, identities, windowsRoot: wire.root, crossIdentity: identity };
    return retained;
  } finally {
    if (imageId) {
      try { ok(await runner.windows("imageDiscard", { id: imageId })); }
      catch (error) {
        if (retained) await cleanStage(fs, { ...wire, expected: expectedIds(retained.identities) });
        throw uncertain(wire.path, new Error(`temporary image cleanup failed: ${error.message}`));
      }
    }
  }
}
async function commitClipboard({ receipt, current }, runner) {
  const wire = coords(receipt);
  wire.root = receipt.windowsRoot ?? await runner.windowsPath(wire.root, Date.now() + METADATA_MS);
  if (!validSequence(receipt.sequence)) throw malformed();
  const fs = fsRoute(runner, wire.root);
  wire.expected = expectedIds(receipt.identities);
  const payload = { ...wire, sequence: receipt.sequence };
  if (fs === runner.linux) {
    payload.sequenceCommand = encodedCommand(psSource({ action: "sequence", sequence: receipt.sequence, item: receipt.item }, scriptFor("sequence")));
  }
  checkCurrent(current);
  if (receipt.crossIdentity !== undefined) {
    const guard = fs === runner.linux ? runner.windows : runner.linux;
    if (receipt.crossIdentity !== await guardSource(guard, receipt.item.path)) throw new Error("Clipboard source identity changed");
    checkCurrent(current);
  }
  try {
    const result = await fs("commit", payload, { timeout: FILE_MS });
    if (result.committed !== true) throw malformed();
  } catch (error) {
    if (error.helperError && !error.uncertain) throw error;
    const recovered = await inspect(fs, wire);
    if (recovered.state !== "committed") throw uncertain(wire.path, error);
    try {
      const ids = expectedIds(stageReply(recovered.receipt ?? {}, wire));
      for (const key of Object.keys(wire.expected)) {
        if (JSON.stringify(ids[key]) !== JSON.stringify(wire.expected[key])) throw malformed();
      }
    } catch (invalid) { throw uncertain(wire.path, invalid); }
  }
  // The retained receipt made reconciliation possible; only the verified
  // staging directory is retired. Never undo an already verified publication.
  try {
    await cleanStage(fs, wire);
    return { committed: true };
  } catch (error) {
    return { committed: true, cleanupWarning: error.message };
  }
}

export async function windowsClipboard(action, payload, { exec, wsl = false }) {
  const runner = makeRunner(exec, wsl);
  const input = payload ?? {};
  switch (action) {
    case "sequence": {
      const { sequence } = await runner.windows("sequence");
      if (!validSequence(sequence)) throw malformed();
      return sequence;
    }
    case "copy": return copyClipboard(input, runner);
    case "read": {
      checkCurrent(input.current);
      const deadline = Date.now() + METADATA_MS;
      const distro = wsl ? await runner.activeDistro(deadline) : undefined;
      checkCurrent(input.current);
      const read = await runner.windows("read", { wsl, distro }, { deadline });
      checkCurrent(input.current);
      return read;
    }
    case "stage": return stageClipboard(input, runner);
    case "commit": return commitClipboard(input, runner);
    case "discard": {
      const wire = coords(input.receipt);
      wire.root = input.receipt.windowsRoot ?? await runner.windowsPath(wire.root, Date.now() + METADATA_MS);
      await cleanStage(fsRoute(runner, wire.root), { ...wire, expected: expectedIds(input.receipt.identities) });
      return { ok: true };
    }
    default: throw new Error(`Unknown clipboard action: ${action}`);
  }
}
