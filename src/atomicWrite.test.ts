import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { atomicWriteFileSync, readAllJson, readJson } from "./atomicWrite.js";

let scratchDir: string;

afterEach(() => {
  if (scratchDir) {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
});

function newScratchDir(): string {
  scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "atomic-write-test-"));
  return scratchDir;
}

describe("atomicWriteFileSync", () => {
  test("writes the file with the given content", () => {
    const filePath = path.join(newScratchDir(), "out.json");
    atomicWriteFileSync(filePath, '{"a":1}');
    assert.equal(fs.readFileSync(filePath, "utf-8"), '{"a":1}');
  });

  test("creates the file when it doesn't exist yet", () => {
    const filePath = path.join(newScratchDir(), "fresh.json");
    assert.equal(fs.existsSync(filePath), false);
    atomicWriteFileSync(filePath, "hello");
    assert.equal(fs.existsSync(filePath), true);
  });

  test("overwrites an existing file's content", () => {
    const filePath = path.join(newScratchDir(), "out.json");
    atomicWriteFileSync(filePath, "first");
    atomicWriteFileSync(filePath, "second");
    assert.equal(fs.readFileSync(filePath, "utf-8"), "second");
  });

  test("leaves no leftover temp file behind", () => {
    const dir = newScratchDir();
    const filePath = path.join(dir, "out.json");
    atomicWriteFileSync(filePath, "data");
    const entries = fs.readdirSync(dir);
    assert.deepEqual(entries, ["out.json"]);
  });
});

describe("readJson", () => {
  test("a corrupt file throws an error naming the file", () => {
    scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "readjson-"));
    const file = path.join(scratchDir, "bad.json");
    fs.writeFileSync(file, "{ not json");
    assert.throws(() => readJson(file), /Failed to parse.*bad\.json.*corrupted/);
  });
});

describe("atomicWriteFileSync failure", () => {
  test("leaves no temp file behind when the write fails", () => {
    scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "atomic-"));
    const target = path.join(scratchDir, "dir.json");
    fs.mkdirSync(target); // renaming a file over a directory fails
    assert.throws(() => atomicWriteFileSync(target, "x"));
    assert.deepEqual(fs.readdirSync(scratchDir), ["dir.json"]);
  });
});

describe("readAllJson", () => {
  test("skips valid JSON that isn't an object with a string name", () => {
    const dir = newScratchDir();
    fs.writeFileSync(path.join(dir, "good.json"), '{"name":"Bob"}');
    fs.writeFileSync(path.join(dir, "null.json"), "null");
    fs.writeFileSync(path.join(dir, "noname.json"), '{"title":"x"}');
    const { items, skipped } = readAllJson<{ name: string }>(dir);
    assert.deepEqual(items, [{ name: "Bob" }]);
    assert.equal(skipped.length, 2);
  });
});
