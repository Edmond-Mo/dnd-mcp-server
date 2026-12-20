import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { fuzzyMatch } from "./fuzzyMatch.js";

describe("fuzzyMatch", () => {
  test("resolves a partial name to its unique containing candidate", () => {
    assert.equal(fuzzyMatch("goblin", ["goblin-boss", "orc"]), "goblin-boss");
  });

  test("prefers the shortest containing candidate when it's uniquely shortest", () => {
    assert.equal(
      fuzzyMatch("goblin", ["goblin-boss", "goblin-boss-2024"]),
      "goblin-boss",
    );
  });

  test("returns undefined for an ambiguous partial match (same-length candidates)", () => {
    assert.equal(fuzzyMatch("goblin", ["goblin-boss", "goblin-fool"]), undefined);
  });

  test("tolerates a small typo via edit distance", () => {
    assert.equal(fuzzyMatch("goblyn", ["goblin", "orc"]), "goblin");
  });

  test("returns undefined when nothing is close enough", () => {
    assert.equal(fuzzyMatch("nonexistent-creature", ["goblin", "orc"]), undefined);
  });

  test("returns undefined for an edit-distance tie", () => {
    assert.equal(fuzzyMatch("cat", ["car", "cap"]), undefined);
  });

  test("is case-insensitive", () => {
    assert.equal(fuzzyMatch("GOBLYN", ["goblin"]), "goblin");
  });

  test("returns undefined for an empty query or candidate list", () => {
    assert.equal(fuzzyMatch("", ["goblin"]), undefined);
    assert.equal(fuzzyMatch("goblin", []), undefined);
  });
});

describe("adjacent swaps", () => {
  test("a swapped pair of letters counts as one typo", () => {
    assert.equal(fuzzyMatch("Thron", ["Thorn", "Pike"]), "Thorn");
  });
});
