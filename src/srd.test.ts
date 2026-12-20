import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  srdSlugify,
  findMonster,
  findMonsterExact,
  findEquipment,
  findMagicItem,
  findCondition,
  listConditions,
  listMagicItems,
  listEquipment,
  equipmentCostInGold,
  resaleValueInGold,
  itemValueInGold,
  salePrice,
  validateShopStock,
  monsterStatBlock,
} from "./srd.js";
import { lootTables } from "./loot.js";

describe("srdSlugify", () => {
  test("lowercases and hyphenates", () => {
    assert.equal(srdSlugify("Goblin"), "goblin");
    assert.equal(srdSlugify("Adamantine Armor"), "adamantine-armor");
  });

  test("strips plus signs and collapses punctuation into hyphens", () => {
    assert.equal(srdSlugify("Ammunition, +1"), "ammunition-1");
  });
});

describe("findMonsterExact", () => {
  test("finds an entry whose cached file isn't named after it", () => {
    assert.equal((findMonsterExact("Wererat, Rat Form") as { name: string }).name, "Wererat, Rat Form");
    assert.equal((findMagicItem("Black Dragon Scale Mail") as { name: string }).name, "Black Dragon Scale Mail");
  });

  test("returns an exact match but refuses findMonster's close guess", () => {
    assert.equal((findMonsterExact("goblin") as { name: string }).name, "Goblin");
    assert.throws(() => findMonsterExact("dragon"), /closest is "Pseudodragon"/);
  });
});

describe("findMonster", () => {
  test("returns the cached monster data", () => {
    const goblin = findMonster("Goblin") as { index: string; xp: number; hit_points: number };
    assert.equal(goblin.index, "goblin");
    assert.equal(goblin.xp, 50);
    assert.equal(goblin.hit_points, 7);
  });

  test("is case-insensitive", () => {
    const goblin = findMonster("gOBLIN") as { index: string };
    assert.equal(goblin.index, "goblin");
  });

  test("tolerates a small typo via fuzzy matching", () => {
    const goblin = findMonster("Goblim") as { index: string };
    assert.equal(goblin.index, "goblin");
  });

  test("throws for an unknown monster", () => {
    assert.throws(() => findMonster("Nonexistent Creature"), /not found/);
  });
});

describe("findEquipment", () => {
  test("returns the cached equipment data", () => {
    const longsword = findEquipment("Longsword") as {
      index: string;
      damage: { damage_dice: string };
    };
    assert.equal(longsword.index, "longsword");
    assert.equal(longsword.damage.damage_dice, "1d8");
  });

  test("resolves a missing hyphen via fuzzy matching", () => {
    const chainmail = findEquipment("Chainmail") as { index: string };
    assert.equal(chainmail.index, "chain-mail");
  });

  test("throws for unknown equipment", () => {
    assert.throws(() => findEquipment("Nonexistent Item"), /not found/);
  });
});

describe("findMagicItem", () => {
  test("returns the cached magic item data", () => {
    const armor = findMagicItem("Adamantine Armor") as { index: string };
    assert.equal(armor.index, "adamantine-armor");
  });

  test("throws for an unknown magic item", () => {
    assert.throws(() => findMagicItem("Nonexistent Artifact"), /not found/);
  });
});

describe("findCondition", () => {
  test("returns the cached condition data", () => {
    const prone = findCondition("Prone") as { index: string; desc: string[] };
    assert.equal(prone.index, "prone");
    assert.ok(prone.desc.length > 0);
  });

  test("is case-insensitive", () => {
    const prone = findCondition("pRONE") as { index: string };
    assert.equal(prone.index, "prone");
  });

  test("resolves a partial name via fuzzy matching", () => {
    const frightened = findCondition("Frighten") as { index: string };
    assert.equal(frightened.index, "frightened");
  });

  test("throws for an unknown condition", () => {
    assert.throws(() => findCondition("Nonexistent Condition"), /not found/);
  });
});

describe("listConditions", () => {
  test("returns all 15 SRD conditions", () => {
    const conditions = listConditions();
    assert.equal(conditions.length, 15);
    assert.ok(conditions.includes("Prone"));
    assert.ok(conditions.includes("Poisoned"));
  });
});

describe("listMagicItems", () => {
  test("returns all 362 cached magic items, each with a name and rarity", () => {
    // Only the cached SRD: a developer's own homebrew in data/ must not break the count.
    const items = listMagicItems().filter(i => !i.homebrew);
    assert.equal(items.length, 362);
    const ring = items.find(i => i.name === "Ring of Protection");
    assert.deepEqual(ring, { name: "Ring of Protection", rarity: "Rare" });
  });
});

describe("resaleValueInGold", () => {
  test("pays half the cost of the exact item, ignoring case and spacing", () => {
    assert.equal(resaleValueInGold("Longsword"), 7.5);
    assert.equal(resaleValueInGold("chainmail"), 37.5);
  });

  test("refuses a near-miss instead of pricing it as the plain item", () => {
    for (const name of ["Longsword +1", "Plate Armor +2", "Shield +1", "Rope"]) {
      assert.throws(() => resaleValueInGold(name), /not found/, name);
    }
  });
});

describe("item pricing", () => {
  test("values mundane gear by cost and magic items by rarity", () => {
    assert.equal(itemValueInGold("Longsword"), 15);
    assert.equal(itemValueInGold("Ring of Protection"), 5000);
    assert.equal(itemValueInGold("Not A Real Thing"), undefined);
  });

  test("prices 2024-only names from the 2024 SRD: equipment by cost, magic items by rarity", () => {
    assert.equal(itemValueInGold("Light Crossbow"), 25);
    assert.equal(itemValueInGold("Holy Avenger (Longsword)"), 200000);
  });

  test("looted scrolls and trinkets have a value, so a sale can't be hand-priced up to the unpriced cap", () => {
    assert.equal(itemValueInGold("Spell Scroll: Sleep"), 100); // the bare 2024 scroll loot hands out is Common
    assert.equal(itemValueInGold("Spell Scroll (3rd): Fireball"), 500); // a 2014 scroll keeps its own rarity
    const trinket = lootTables().trinkets[0];
    assert.equal(itemValueInGold(trinket), 0.1);
    assert.throws(() => salePrice(trinket, 500), /at most 0.05 gp/);
    assert.throws(() => salePrice("Spell Scroll: Sleep", 500), /at most 50 gp/);
  });

  test("a sale pays half the value, a lower price is allowed, a higher one is refused", () => {
    assert.equal(salePrice("Longsword"), 7.5);
    assert.equal(salePrice("Longsword", 5), 5);
    assert.throws(() => salePrice("Longsword", 8), /at most 7.5 gp/);
    assert.equal(salePrice("Ring of Protection"), 2500);
  });

  test("a gem or art object is worth its (N gp) and sells for all of it", () => {
    const gem = "A jade hairpin carved as a coiled river eel (25 gp)";
    assert.equal(itemValueInGold(gem), 25);
    assert.equal(salePrice(gem), 25);
    assert.equal(salePrice(gem, 20), 20);
    assert.throws(() => salePrice(gem, 26), /at most 25 gp \(its full 25 gp value\)/);
  });

  test("a made-up (N gp) name, or a real description at the wrong value, has no value", () => {
    assert.equal(itemValueInGold("Rock (5000 gp)"), undefined);
    assert.equal(itemValueInGold("A jade hairpin carved as a coiled river eel (5000 gp)"), undefined);
    assert.throws(() => salePrice("Rock (5000 gp)"), /No catalog price/);
  });

  test("an unpriced item needs a price, capped", () => {
    assert.throws(() => salePrice("Not A Real Thing"), /pass "price"/);
    assert.equal(salePrice("Not A Real Thing", 500), 500);
    assert.throws(() => salePrice("Not A Real Thing", 501), /capped at 500/);
  });

  test("shop prices are never free and stay near the catalog value", () => {
    assert.doesNotThrow(() => validateShopStock([{ itemName: "Longsword", price: 7.5 }, { itemName: "Longsword", price: 45 }, { itemName: "Odd Trinket", price: 0.01 }]));
    assert.throws(() => validateShopStock([{ itemName: "Odd Trinket", price: 0 }]), /above 0/);
    assert.throws(() => validateShopStock([{ itemName: "Longsword", price: 7 }]), /from 7.5 to 45/);
    assert.throws(() => validateShopStock([{ itemName: "Longsword", price: 46 }]), /from 7.5 to 45/);
  });

  test("a gem or art object is never stocked below what it sells back for", () => {
    const gem = "A violet amethyst cut into a teardrop (100 gp)";
    assert.equal(salePrice(gem), 100);
    assert.throws(() => validateShopStock([{ itemName: gem, price: 50 }]), /from 100 to 300/);
    assert.doesNotThrow(() => validateShopStock([{ itemName: gem, price: 100 }]));
  });
});

describe("equipmentCostInGold", () => {
  test("passes a gp cost through unchanged", () => {
    assert.equal(equipmentCostInGold(findEquipment("Longsword")), 15);
  });

  test("converts an sp cost to gp", () => {
    assert.equal(equipmentCostInGold(findEquipment("Spike, iron")), 0.1);
  });

  test("converts a cp cost to gp", () => {
    assert.equal(equipmentCostInGold(findEquipment("Bucket")), 0.05);
  });

  test("throws for an entry with no cost field", () => {
    assert.throws(() => equipmentCostInGold({}), /no cost field/);
  });

  test("throws for an unrecognized currency unit", () => {
    assert.throws(
      () => equipmentCostInGold({ cost: { quantity: 1, unit: "doubloons" } }),
      /Unrecognized currency unit/,
    );
  });
});

describe("listEquipment", () => {
  test("returns all 237 cached equipment entries", () => {
    const items = listEquipment().filter(i => !i.homebrew);
    assert.equal(items.length, 237);
    assert.ok(items.some(i => i.name === "Longsword"));
  });
});

describe("monsterStatBlock versatile weapons", () => {
  test("a choose damage entry uses its one-handed option", () => {
    const spear = monsterStatBlock(findMonsterExact("Guard")).actions.find(a => a.name === "Spear");
    assert.deepEqual(spear?.damage, ["1d6+1 piercing"]);
    const longsword = monsterStatBlock(findMonsterExact("Erinyes")).actions.find(a => a.name === "Longsword");
    assert.deepEqual(longsword?.damage, ["1d8+4 slashing", "3d8 poison"]);
  });
});
