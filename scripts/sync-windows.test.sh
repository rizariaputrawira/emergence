#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fake_bin="$tmp/fake-herdr-app"
log_file="$tmp/calls.log"
cat > "$fake_bin" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$SYNC_TEST_LOG"
exit 0
EOF
chmod +x "$fake_bin"

export SYNC_TEST_LOG="$log_file"
export HERDR_APP_BIN="$fake_bin"

# 1. WSL mode in settings.json: syncs files, skips tests/pycache, checks, and reloads
h_wsl="$tmp/home-wsl"
mkdir -p "$h_wsl/mods"
printf '{"wsl":"Ubuntu"}\n' > "$h_wsl/settings.json"
out="$(HERDR_APP_HOME="$h_wsl" bash scripts/sync-windows.sh quota)"
echo "$out" | grep -q "mode: wsl:Ubuntu" || { echo "FAIL: expected mode: wsl:Ubuntu, got: $out"; exit 1; }
[ -f "$h_wsl/mods/quota/main.js" ] || { echo "FAIL: quota/main.js not copied"; exit 1; }
[ ! -f "$h_wsl/mods/quota/main.test.js" ] || { echo "FAIL: quota/main.test.js should be skipped"; exit 1; }
grep -q "^check " "$log_file" || { echo "FAIL: check not called"; exit 1; }
grep -q "^do layout.switch --name main" "$log_file" || { echo "FAIL: layout.switch main not called"; exit 1; }
grep -q "^do layout.switch --name emergence" "$log_file" || { echo "FAIL: layout.switch emergence not called"; exit 1; }

# 2. Native Windows mode in settings.json (no wsl key)
: > "$log_file"
h_win="$tmp/home-win"
mkdir -p "$h_win/mods"
printf '{}\n' > "$h_win/settings.json"
out2="$(HERDR_APP_HOME="$h_win" bash scripts/sync-windows.sh agent-graph)"
echo "$out2" | grep -q "mode: windows" || { echo "FAIL: expected mode: windows, got: $out2"; exit 1; }
[ -f "$h_win/mods/agent-graph/adapters/claude.py" ] || { echo "FAIL: nested adapters/claude.py not copied"; exit 1; }
grep -q "^check " "$log_file" || { echo "FAIL: check not called in windows mode"; exit 1; }

# 3. --no-reload and --dry-run
: > "$log_file"
HERDR_APP_HOME="$h_win" bash scripts/sync-windows.sh --no-reload quota >/dev/null
grep -q "^check " "$log_file" || { echo "FAIL: --no-reload should still run check"; exit 1; }
if grep -q "^do layout.switch" "$log_file"; then
  echo "FAIL: --no-reload should not reload layout"
  exit 1
fi

: > "$log_file"
h_dry="$tmp/home-dry"
mkdir -p "$h_dry/mods"
HERDR_APP_HOME="$h_dry" bash scripts/sync-windows.sh --dry-run quota >/dev/null
[ ! -d "$h_dry/mods/quota" ] || { echo "FAIL: --dry-run should not copy files"; exit 1; }
[ ! -s "$log_file" ] || { echo "FAIL: --dry-run should not call herdr-app"; exit 1; }

# 4. Existing symlink at mods/quota is replaced by a regular directory with .emergence-source
: > "$log_file"
h_sym="$tmp/home-sym"
mkdir -p "$h_sym/mods"
ln -s "$(pwd -P)/mods/quota" "$h_sym/mods/quota"
HERDR_APP_HOME="$h_sym" bash scripts/sync-windows.sh quota >/dev/null
[ ! -L "$h_sym/mods/quota" ] && [ -d "$h_sym/mods/quota" ] || { echo "FAIL: symlink at mods/quota not replaced by directory"; exit 1; }
[ -f "$h_sym/mods/quota/.emergence-source" ] || { echo "FAIL: .emergence-source not written"; exit 1; }

# 5. HerdrManual auto-discovery picks highest version (0.1.21 > 0.1.9) when HERDR_APP_BIN is unset
h_man_user="$tmp/man-user"
h_man="$h_man_user/.config/herdr-app"
mkdir -p "$h_man/mods" "$h_man_user/AppData/Local/HerdrManual/0.1.9/herdr-app" "$h_man_user/AppData/Local/HerdrManual/0.1.21/herdr-app"
man_log="$tmp/man.log"
for v in 0.1.9 0.1.21; do
  printf '#!/usr/bin/env bash\necho "%s:$*" >> "%s"\nexit 0\n' "$v" "$man_log" > "$h_man_user/AppData/Local/HerdrManual/$v/herdr-app/herdr-app.exe"
  chmod +x "$h_man_user/AppData/Local/HerdrManual/$v/herdr-app/herdr-app.exe"
done
(
  unset HERDR_APP_BIN
  PATH="/usr/bin:/bin" HERDR_APP_HOME="$h_man" bash scripts/sync-windows.sh --no-reload quota >/dev/null
)
grep -q '^0\.1\.21:check ' "$man_log" || { echo "FAIL: HerdrManual 0.1.21 not chosen"; exit 1; }
! grep -q '^0\.1\.9:' "$man_log" || { echo "FAIL: HerdrManual 0.1.9 was chosen over 0.1.21"; exit 1; }

echo "PASS: sync-windows.test.sh"
