import "./testDataDir.js"
import { dataDir } from "./paths.js";
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { Character } from "./character.js";
import {
  slugify,
  save,
  load,
  exists,
  loadOrThrow,
  deleteCharacter,
  listCharacters,
} from "./characterStore.js";

const charactersDir = path.join(dataDir, "characters");

// Only the character files this test file itself creates get deleted -- a blanket
// rmSync(charactersDir) would also wipe real, unrelated saved characters that happen to be
// sitting in data/characters/ (e.g. a character from an actual playthrough) when the suite runs.
const createdNames: string[] = [];

afterEach(() => {
  for (const name of createdNames) {
    fs.rmSync(path.join(charactersDir, `${slugify(name)}.json`), { force: true });
  }
  createdNames.length = 0;
});

function makeCharacter(name: string): Character {
  createdNames.push(name);
  return new Character({
    name,
    abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    maxHP: 10,
    ac: 10,
  });
}

describe("slugify", () => {
  test("lowercases and replaces whitespace with underscores", () => {
    assert.equal(slugify("Sir Reginald"), "sir_reginald");
  });

  test("is case-insensitive", () => {
    assert.equal(slugify("Grog"), slugify("GROG"));
  });

  test("strips path-traversal characters", () => {
    const slug = slugify("../../etc/passwd");
    assert.ok(!slug.includes("/"));
    assert.ok(!slug.includes(".."));
  });

  test("throws when the result would be empty", () => {
    assert.throws(() => slugify(""));
    assert.throws(() => slugify("!!!"));
  });
});

describe("save / load", () => {
  test("round-trips a character through disk", () => {
    const character = makeCharacter("Grog");
    character.takeDamage(3);
    save(character);

    const restored = load("Grog");
    assert.ok(restored instanceof Character);
    assert.deepEqual(restored.toJSON(), character.toJSON());
  });

  test("load throws for a character that was never saved", () => {
    assert.throws(() => load("Nobody"));
  });

  test("save overwrites a previously saved character with the same name", () => {
    save(makeCharacter("Scanlan"));
    const updated = makeCharacter("Scanlan");
    updated.takeDamage(7);
    save(updated);

    assert.equal(load("Scanlan").hp, 3);
  });
});

describe("exists", () => {
  test("false before save, true after", () => {
    assert.equal(exists("Vax"), false);
    save(makeCharacter("Vax"));
    assert.equal(exists("Vax"), true);
  });
});

describe("loadOrThrow", () => {
  test("returns the character when it exists", () => {
    save(makeCharacter("Pike"));
    const character = loadOrThrow("Pike");
    assert.equal(character.name, "Pike");
  });

  test("throws a friendly error when it doesn't", () => {
    assert.throws(() => loadOrThrow("Nobody"), /does not exist/);
  });
});

describe("listCharacters", () => {
  // A shared, writable directory (unlike srd.ts's read-only caches) may already hold real,
  // unrelated saved characters from actual play -- these tests only assert on the specific
  // characters they create, never on the full result's exact contents/length.
  test("includes characters saved by this test, as real Character instances", () => {
    save(makeCharacter("Grog"));
    save(makeCharacter("Pike"));

    const names = listCharacters().characters.map(c => c.name);
    assert.ok(names.includes("Grog"));
    assert.ok(names.includes("Pike"));
    assert.ok(listCharacters().characters.every(c => c instanceof Character));
  });

  test("skips a valid-JSON file that isn't a character, here and in loadOrThrow's suggestion", () => {
    const badFile = path.join(charactersDir, "store_test_wrong_shape.json");
    fs.mkdirSync(charactersDir, { recursive: true });
    fs.writeFileSync(badFile, JSON.stringify({ name: "Store Test Wrong Shape" }));
    try {
      assert.ok(listCharacters().skipped.some(s => s.includes("Store Test Wrong Shape")));
      assert.throws(() => loadOrThrow("Store Test Nobody"), /does not exist/);
    } finally {
      fs.rmSync(badFile, { force: true });
    }
  });

  test("ignores a stray non-.json file in the characters directory", () => {
    const strayFile = path.join(charactersDir, "README.txt");
    fs.mkdirSync(charactersDir, { recursive: true });
    fs.writeFileSync(strayFile, "not a character");
    try {
      assert.doesNotThrow(() => listCharacters());
    } finally {
      fs.rmSync(strayFile, { force: true });
    }
  });

  test("a corrupt character file is reported in skipped instead of hiding every other character", () => {
    save(makeCharacter("Grog"));
    const corruptFile = path.join(charactersDir, "zz_corrupt_list_test.json");
    fs.writeFileSync(corruptFile, "{not valid json");
    try {
      const { characters, skipped } = listCharacters();
      assert.ok(characters.some(c => c.name === "Grog"));
      assert.ok(skipped.some(s => /Failed to parse.*zz_corrupt_list_test\.json/.test(s)));
    } finally {
      fs.rmSync(corruptFile, { force: true });
    }
  });
});

describe("deleteCharacter", () => {
  test("removes an existing character", () => {
    save(makeCharacter("Keyleth"));
    assert.equal(exists("Keyleth"), true);

    deleteCharacter("Keyleth");
    assert.equal(exists("Keyleth"), false);
  });

  test("throws a friendly error for a character that doesn't exist", () => {
    assert.throws(() => deleteCharacter("Nobody"), /does not exist/);
  });
});

describe("loadOrThrow suggestions", () => {
  test("a near-miss name suggests the saved character", () => {
    save(makeCharacter("Zephyrine Quillfeather"));
    assert.throws(() => loadOrThrow("Zephyrine Quilfeather"), /Did you mean "Zephyrine Quillfeather"\?/);
  });
});
