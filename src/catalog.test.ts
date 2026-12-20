import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loreFind, loreList, srdList, srdLookup } from "./catalog.js";
import { findMonster, monsterStatBlock } from "./srd.js";

describe("monsterStatBlock", () => {
  test("a goblin keeps what a DM runs a fight from", () => {
    const goblin = monsterStatBlock(findMonster("Goblin"));
    assert.equal(goblin.ac, 15);
    assert.equal(goblin.hp, 7);
    assert.equal(goblin.speed, "walk 30 ft.");
    assert.equal(goblin.abilities.dex, 14);
    const scimitar = goblin.actions.find(a => a.name === "Scimitar")!;
    assert.equal(scimitar.toHit, 4);
    assert.deepEqual(scimitar.damage, ["1d6+2 slashing"]);
    assert.ok(goblin.specialAbilities.includes("Nimble Escape"));
    assert.ok(JSON.stringify(goblin).length < JSON.stringify(findMonster("Goblin")).length);
  });

  test("save-based actions carry their DC and recharge", () => {
    const dragon = monsterStatBlock(findMonster("Adult Red Dragon"));
    const breath = dragon.actions.find(a => a.name.startsWith("Fire Breath"))!;
    assert.deepEqual(breath.dc, { ability: "dex", value: 21, onSave: "half" });
    assert.equal(breath.usage, "recharge 5-6");
  });
});

describe("srdLookup / srdList routing", () => {
  test("defaults to the cached ruleset and accepts an explicit one", () => {
    assert.equal((srdLookup("monster", "goblin") as { ac: number }).ac, 15);
    assert.ok("armor_class" in (srdLookup("monster", "goblin", undefined, "full") as object));
    assert.equal((srdLookup("spell", "Fireball") as { name: string }).name, "Fireball");
    assert.equal(srdList("magic_item").ruleset, "2024");
    assert.equal(srdList("magic_item", "2014").ruleset, "2014");
    const page = srdList("magic_item", undefined, 10, 5);
    assert.equal(page.entries.length, 10);
    assert.equal(page.offset, 5);
    assert.ok(page.total > 800);
    assert.deepEqual(page.entries[0], srdList("magic_item").entries[5]);
  });

  test("a category missing from the chosen ruleset says which ones exist", () => {
    assert.throws(() => srdLookup("spell", "Fireball", "2014"), /No 2014 SRD data for "spell" -- available: 2024/);
  });
});

describe("lore", () => {
  test("lists page with one-sentence summaries; find returns the full entry", () => {
    const page = loreList("npc", 2, 0);
    assert.equal(page.entries.length, 2);
    assert.ok(page.total >= 2);
    assert.ok(!page.entries[0].summary.includes("\n"));
    const full = loreFind("npc", page.entries[0].name) as { name: string; disposition: string };
    assert.equal(full.name, page.entries[0].name);
    const seeds = loreList("campaign_seed", 100);
    assert.equal((loreFind("campaign_seed", seeds.entries[0].name) as { id: string }).id, seeds.entries[0].name);
  });
});
