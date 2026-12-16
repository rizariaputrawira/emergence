import { test, expect } from "bun:test";
import { previewName, previewOf, stalePreviews } from "./handoff.js";

// .previews/<base>-<size>-<mtime>-<bg>.png: the drawings window's real preview of one version, in one theme.
const NAMES = ["untitled-30-40-000000.png", "untitled-2-30-40-000000.png", "untitled-2-50-60-ffffff.png", "untitled-30-40.svg", "untitled-x-y-0.png"];

test("previewName: the drawing's base, its sum's two numbers and the background", () => {
  expect(previewName("pay", "1:2", "#121212")).toBe("pay-1-2-121212.png");
});

test("stalePreviews: this drawing's other pictures only, never untitled-2's when untitled's is made", () => {
  expect(stalePreviews(NAMES, "untitled", "untitled-31-41-000000.png")).toEqual(["untitled-30-40-000000.png"]);
  expect(stalePreviews(NAMES, "untitled-2", "untitled-2-50-60-ffffff.png")).toEqual(["untitled-2-30-40-000000.png"]);
});

test("previewOf: this version's picture, whatever the theme; another drawing's or version's never", () => {
  expect(previewOf(NAMES, "untitled", "30:40")).toBe("untitled-30-40-000000.png");
  expect(previewOf(NAMES, "untitled", "2:30")).toBeNull();
  expect(previewOf(NAMES, "untitled-2", "50:60")).toBe("untitled-2-50-60-ffffff.png");
  expect(previewOf(NAMES, "untitled", null)).toBeNull();
});

import { WANT, wantRecord, wanted, isAbsolutePath, samePath, requestedFile } from "./handoff.js";
test("want.json: ⌘E asks for one drawing's picture at one version; only a drawing's name and a size:mtime sum are taken", () => {
  expect(WANT("/app")).toBe("/app/data/excalidraw/want.json");
  expect(wanted(wantRecord("login flow.excalidraw", "12:34"))).toEqual({ name: "login flow.excalidraw", sum: "12:34" });
  for (const bad of ["", "{oops", "null", '{"name":"../x.excalidraw","sum":"1:2"}', '{"name":"a/b.excalidraw","sum":"1:2"}', '{"name":"a.txt","sum":"1:2"}', '{"name":"a.excalidraw","sum":"1:2:3"}', '{"name":"a.excalidraw"}'])
    expect(wanted(bad)).toBeNull();
});

test("isAbsolutePath, samePath, and requestedFile support Windows, UNC, WSL, and mixed slashes", () => {
  expect(isAbsolutePath("/tmp/a.excalidraw")).toBe(true);
  expect(isAbsolutePath("C:\\Users\\me\\a.excalidraw")).toBe(true);
  expect(isAbsolutePath("D:/work/a.excalidraw")).toBe(true);
  expect(isAbsolutePath("\\\\wsl.localhost\\Ubuntu\\home\\me\\a.excalidraw")).toBe(true);
  expect(isAbsolutePath("relative.excalidraw")).toBe(false);

  expect(samePath("C:\\Users\\Me\\a.excalidraw", "c:/users/me/a.excalidraw")).toBe(true);
  expect(samePath("C:\\Users\\Me\\a.excalidraw", "/mnt/c/Users/Me/a.excalidraw")).toBe(true);
  expect(samePath("\\\\wsl.localhost\\Ubuntu\\home\\me\\a.excalidraw", "/home/me/a.excalidraw")).toBe(true);
  expect(samePath("/home/Me/a.excalidraw", "/home/me/a.excalidraw")).toBe(false);

  expect(requestedFile('{"file":"C:\\\\Users\\\\me\\\\a.excalidraw"}', null, "C:\\Users\\me")).toBe("C:\\Users\\me\\a.excalidraw");
  expect(requestedFile('{"file":"C:\\\\Users\\\\me\\\\a.excalidraw"}', "/mnt/c/Users/me/a.excalidraw", "C:\\Users\\me")).toBeNull();
  expect(requestedFile('{"file":"~\\\\d\\\\a.excalidraw"}', null, "C:\\Users\\me")).toBe("C:\\Users\\me\\d\\a.excalidraw");
  expect(requestedFile('{"file":"\\\\\\\\wsl.localhost\\\\Ubuntu\\\\home\\\\me\\\\a.excalidraw"}', "/home/me/a.excalidraw", "/home/me")).toBeNull();
});
