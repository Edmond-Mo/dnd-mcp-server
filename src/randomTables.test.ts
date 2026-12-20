import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { npcPicks, rollEncounter, rollNPC } from "./randomTables.js";

/** An rng that returns these values in order, then 0. */
const seq = (...xs: number[]) => () => xs.shift() ?? 0;

describe("rollNPC", () => {
  test("fills every field, and different rolls give different people", () => {
    const a = rollNPC(() => 0);
    const b = rollNPC(() => 0.99);
    for (const npc of [a, b]) {
      const { reactions, ...rest } = npc;
      for (const value of [...Object.values(rest), ...Object.values(reactions)]) assert.ok(value.length > 0);
      assert.deepEqual(Object.keys(reactions), ["attacked", "bribed", "threatened", "betrayed", "flattered"]);
    }
    assert.notEqual(a.name, b.name);
    assert.match(a.name, /^\S+ \S+$/);
    assert.notEqual(a.flaw, b.flaw);
    assert.notEqual(a.look, b.look);
    assert.notEqual(a.reactions.bribed, b.reactions.bribed);
    assert.notEqual(a.mood, b.mood);
  });
});

describe("rollNPC taken names", () => {
  test("never reuses a word of a name already in play", () => {
    const first = rollNPC(() => 0);
    const again = rollNPC(() => 0, {}, [first.name]);
    for (const word of first.name.split(" ")) assert.ok(!again.name.split(" ").includes(word));
  });
});

describe("rollEncounter", () => {
  test("a requested difficulty is what the DMG math says the group is", () => {
    for (const difficulty of ["easy", "medium", "hard", "deadly"] as const) {
      for (const r of [0, 0.5, 0.99]) {
        const result = rollEncounter([3, 3, 3, 3], { difficulty }, () => r);
        assert.equal(result.difficulty, difficulty);
        assert.equal(result.difficultyRolled, false);
        assert.ok(result.count >= 1 && result.count <= 8);
      }
    }
  });

  test("with no difficulty the dice pick it, and a type filter is honored", () => {
    const result = rollEncounter([5], { type: "Undead" }, seq(0.5));
    assert.equal(result.difficultyRolled, true);
    assert.equal(result.type, "undead");
  });

  test("a rolled difficulty nothing fits is rolled again among those that do", () => {
    // A solo level-1 PC has no medium beast group; the planned-fight mix rolls medium at 0.3.
    const result = rollEncounter([1], { type: "beast" }, () => 0.3);
    assert.equal(result.type, "beast");
    assert.notEqual(result.difficulty, "medium");
    assert.throws(() => rollEncounter([1], { type: "beast", difficulty: "medium" }), /makes a medium fight/);
  });

  test("an impossible filter says why instead of returning nothing", () => {
    assert.throws(() => rollEncounter([1], { type: "not-a-type" }), /No not-a-type monster group/);
  });
});

describe("rollNPC remembers its noticeable picks", () => {
  test("rolled to a table's size with the picks remembered, no want, mood or quirk repeats within keepFor", () => {
    const recent: Record<string, string[]> = {};
    const seen: Record<string, string[]> = { npcWants: [], npcMoods: [], npcQuirks: [] };
    let seed = 1;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 60; i++) {
      const npc = rollNPC(rng, recent);
      for (const { table, value, keep } of npcPicks(npc)) {
        assert.ok(!(recent[table] ?? []).includes(value), `${table} repeated "${value}" within ${keep}`);
        recent[table] = [...(recent[table] ?? []), value].slice(-keep);
        seen[table].push(value);
      }
    }
  });
});
