import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  listNPCs,
  findNPC,
  listLocations,
  findLocation,
  listQuestHooks,
  findQuestHook,
  listBBEGs,
  findBBEG,
} from "./lore.js";

describe("NPCs", () => {
  test("listNPCs returns the full seeded roster", () => {
    const npcs = listNPCs();
    assert.ok(npcs.length > 0);
    for (const npc of npcs) {
      assert.equal(typeof npc.name, "string");
      assert.equal(typeof npc.description, "string");
      assert.equal(typeof npc.disposition, "string");
    }
  });

  test("findNPC matches by name, case-insensitively", () => {
    const npc = findNPC("mira ashworth");
    assert.equal(npc.name, "Mira Ashworth");
    assert.equal(npc.statBlock, "commoner");
  });

  test("findNPC resolves a partial name via fuzzy matching", () => {
    const npc = findNPC("Ashworth");
    assert.equal(npc.name, "Mira Ashworth");
  });

  test("findNPC throws for an unknown name", () => {
    assert.throws(() => findNPC("Nobody"), /not found/);
  });
});

describe("Locations", () => {
  test("listLocations returns the full seeded roster", () => {
    const locations = listLocations();
    assert.ok(locations.length > 0);
    for (const location of locations) {
      assert.equal(typeof location.name, "string");
      assert.equal(typeof location.description, "string");
    }
  });

  test("findLocation matches by name, case-insensitively", () => {
    const location = findLocation("the rusty anchor");
    assert.equal(location.name, "The Rusty Anchor");
  });

  test("findLocation throws for an unknown name", () => {
    assert.throws(() => findLocation("Nowhere"), /not found/);
  });
});

describe("Quest hooks", () => {
  test("listQuestHooks returns the full seeded roster", () => {
    const hooks = listQuestHooks();
    assert.ok(hooks.length > 0);
    for (const hook of hooks) {
      assert.equal(typeof hook.name, "string");
      assert.equal(typeof hook.description, "string");
    }
  });

  test("findQuestHook matches by name, case-insensitively", () => {
    const hook = findQuestHook("the missing shipment");
    assert.equal(hook.name, "The Missing Shipment");
  });

  test("findQuestHook throws for an unknown name", () => {
    assert.throws(() => findQuestHook("Nothing"), /not found/);
  });
});

describe("BBEGs", () => {
  test("listBBEGs returns the full seeded roster", () => {
    const bbegs = listBBEGs();
    assert.ok(bbegs.length > 0);
    for (const bbeg of bbegs) {
      assert.equal(typeof bbeg.name, "string");
      assert.equal(typeof bbeg.description, "string");
      assert.equal(typeof bbeg.disposition, "string");
      assert.equal(typeof bbeg.trueGoal, "string");
      assert.equal(typeof bbeg.hook, "string");
      assert.ok(Array.isArray(bbeg.minions));
      assert.ok(Array.isArray(bbeg.tiedLocations));
      assert.ok(Array.isArray(bbeg.escalation));
      assert.ok(bbeg.escalation.length > 0);
    }
  });

  test("findBBEG matches by name, case-insensitively", () => {
    const bbeg = findBBEG("lord varnas kell");
    assert.equal(bbeg.name, "Lord Varnas Kell");
    assert.equal(bbeg.hook, "Blackthorn's Secret");
  });

  test("findBBEG throws for an unknown name", () => {
    assert.throws(() => findBBEG("Nobody"), /not found/);
  });

  test("a calamity BBEG has no minions -- escalation carries that weight instead", () => {
    const withering = findBBEG("The Withering");
    assert.equal(withering.archetype, "calamity");
    assert.deepEqual(withering.minions, []);
  });
});
