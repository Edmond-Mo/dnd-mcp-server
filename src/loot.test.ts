import "./testDataDir.js";
import { describe, test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { canUse, generateHoard, generateMagicItemLoot, generateEquipmentLoot, HOARD_SIZES, inventoryName, lootCreature, lootTables, scrollSpellLevel, trinketPicks, useProfile, valuablePicks } from "./loot.js";
import type { Character } from "./character.js";
import { averagePartyLevel, campaignParty } from "./party.js";
import { parseNotation } from "./dice.js";
import { findMonster, findEquipment, listMagicItems, listEquipment } from "./srd.js";
import { ammunitionFor, findEquipment2024, listMagicItems2024, listEquipment2024, magicItemUse, spellsOfLevel2024 } from "./srd2024.js";
import { hoardLine, lootLine } from "./summary.js";

const ALL_RARITIES = new Set(listMagicItems().map(i => i.rarity));
const MAGIC_ITEM_NAMES = new Set(listMagicItems().map(i => i.name));
const EQUIPMENT_NAMES = new Set(listEquipment().map(i => i.name));
const MAGIC_ITEM_NAMES_2024 = new Set([...listMagicItems2024().map(i => i.name), "Potion of Healing", "Spell Scroll"]);
const EQUIPMENT_NAMES_2024 = new Set(listEquipment2024().map(i => i.name));

describe("generateMagicItemLoot", () => {
  test("throws for a partyLevel outside 1-20", () => {
    assert.throws(() => generateMagicItemLoot(0), /partyLevel must be between 1 and 20/);
    assert.throws(() => generateMagicItemLoot(21), /partyLevel must be between 1 and 20/);
  });

  test("always returns a real cached magic item name and a real rarity", () => {
    for (let i = 0; i < 50; i++) {
      const result = generateMagicItemLoot(10);
      assert.ok(MAGIC_ITEM_NAMES_2024.has(result.name), `${result.name} should be a cached magic item`);
      assert.ok(ALL_RARITIES.has(result.rarity), `${result.rarity} should be a real SRD rarity`);
    }
  });

  test("defaults to the 2024 ruleset and echoes it back", () => {
    const result = generateMagicItemLoot(10);
    assert.equal(result.ruleset, "2024");
  });

  test("an explicit ruleset is echoed back unchanged", () => {
    assert.equal(generateMagicItemLoot(10, "2014").ruleset, "2014");
    assert.equal(generateMagicItemLoot(10, "2024").ruleset, "2024");
  });

  test("never returns 'Varies' -- it isn't a real rarity tier", () => {
    for (let i = 0; i < 100; i++) {
      assert.notEqual(generateMagicItemLoot(20).rarity, "Varies");
    }
  });

  test("a low-level party never rolls above Uncommon", () => {
    for (let i = 0; i < 100; i++) {
      const { rarity } = generateMagicItemLoot(2);
      assert.ok(rarity === "Common" || rarity === "Uncommon", `unexpected rarity ${rarity} at level 2`);
    }
  });

  test("Rare only becomes eligible once the party reaches level 5", () => {
    for (let i = 0; i < 100; i++) {
      assert.notEqual(generateMagicItemLoot(4).rarity, "Rare");
    }
    // Not a guarantee any single roll lands Rare, but across many rolls at level 10 it should show up.
    const rarities = Array.from({ length: 300 }, () => generateMagicItemLoot(10).rarity);
    assert.ok(rarities.includes("Rare"), "expected at least one Rare roll across 300 samples at level 10");
  });

  test("Legendary only becomes eligible at level 17+", () => {
    for (let i = 0; i < 100; i++) {
      assert.notEqual(generateMagicItemLoot(16).rarity, "Legendary");
    }
  });

  test("Common never rolls at level 17+", () => {
    for (let i = 0; i < 100; i++) {
      assert.notEqual(generateMagicItemLoot(17).rarity, "Common");
      assert.notEqual(generateMagicItemLoot(20, "2014").rarity, "Common");
    }
  });
});

describe("generateMagicItemLoot with ruleset: \"2014\"", () => {
  test("always returns a real cached 2014 magic item name", () => {
    for (let i = 0; i < 50; i++) {
      const result = generateMagicItemLoot(10, "2014");
      assert.ok(MAGIC_ITEM_NAMES.has(result.name), `${result.name} should be a cached 2014 magic item`);
      assert.equal(result.ruleset, "2014");
    }
  });

  test("the 2024 Common pool includes Potion of Healing and Spell Scroll", () => {
    const names = new Set(Array.from({ length: 300 }, () => generateMagicItemLoot(1, "2024")).filter(r => r.rarity === "Common").map(r => r.name));
    assert.ok(names.has("Potion of Healing") && names.has("Spell Scroll"), [...names].join(", "));
  });

  test("a low-level party never rolls above Uncommon", () => {
    for (let i = 0; i < 100; i++) {
      const { rarity } = generateMagicItemLoot(2, "2014");
      assert.ok(rarity === "Common" || rarity === "Uncommon", `unexpected rarity ${rarity} at level 2`);
    }
  });
});

describe("spell scrolls roll their spell", () => {
  /** Plays back the given rolls, then 0. */
  const rolls = (...values: number[]) => () => values.shift() ?? 0;
  /** The roll that makes uniformPick land on `entry`. */
  const rollFor = (list: string[], entry: string) => (list.indexOf(entry) + 0.5) / list.length;
  const families = (items: { name: string; rarity: string }[], rarity: string) =>
    [...new Set(items.filter(i => i.rarity === rarity).map(i => i.name.replace(/ \(.*\)$/, "")))];

  test("a 2024 Spell Scroll comes with a real cantrip or level 1 spell", () => {
    const common = families([...listMagicItems2024(), { name: "Potion of Healing", rarity: "Common" }, { name: "Spell Scroll", rarity: "Common" }], "Common");
    for (const [levelRoll, level] of [[0.1, 0], [0.9, 1]] as const) {
      // Level 1: 0.1 lands on Common; then the family, the variant, the spell level, the spell.
      const scroll = generateMagicItemLoot(1, "2024", rolls(0.1, rollFor(common, "Spell Scroll"), 0, levelRoll, 0.5));
      assert.equal(scroll.name, "Spell Scroll");
      assert.ok(spellsOfLevel2024(level).includes(scroll.spell!), `${scroll.spell} should be a level ${level} spell`);
    }
  });

  test("a 2014 Spell Scroll (3rd) gets a level 3 spell", () => {
    const uncommon = families(listMagicItems(), "Uncommon");
    // Level 1: 0.9 lands on Uncommon; the Uncommon scrolls are (2nd) then (3rd).
    const scroll = generateMagicItemLoot(1, "2014", rolls(0.9, rollFor(uncommon, "Spell Scroll"), 0.75, 0.5));
    assert.equal(scroll.name, "Spell Scroll (3rd)");
    assert.ok(spellsOfLevel2024(3).includes(scroll.spell!), `${scroll.spell} should be a level 3 spell`);
  });

  test("scrollSpellLevel reads the bracket and ignores other items", () => {
    assert.equal(scrollSpellLevel("Spell Scroll (Cantrip)"), 0);
    assert.equal(scrollSpellLevel("Spell Scroll (9th)"), 9);
    assert.equal(scrollSpellLevel("Potion of Healing"), undefined);
  });

  test("other items carry no spell key", () => {
    const item = generateMagicItemLoot(1, "2024", rolls(0.1, 0, 0));
    assert.notEqual(item.name, "Spell Scroll");
    assert.ok(!("spell" in item));
  });

  test("the sheet name and the loot line show the spell", () => {
    const scroll = { name: "Spell Scroll", rarity: "Common" as const, ruleset: "2024" as const, spell: "Sleep" };
    assert.equal(inventoryName(scroll), "Spell Scroll: Sleep");
    assert.equal(inventoryName({ name: "Dagger" }), "Dagger");
    assert.equal(lootLine({ creature: "Mage", items: [scroll], gp: 0 }), "Mage carried: Spell Scroll (common magic item, Sleep)");
  });
});

describe("generateEquipmentLoot", () => {
  test("always returns a real cached equipment name", () => {
    for (let i = 0; i < 50; i++) {
      const result = generateEquipmentLoot();
      assert.ok(EQUIPMENT_NAMES_2024.has(result.name), `${result.name} should be cached equipment`);
    }
  });

  test("defaults to the 2024 ruleset and echoes it back", () => {
    assert.equal(generateEquipmentLoot().ruleset, "2024");
  });

  test("an explicit ruleset is echoed back unchanged", () => {
    assert.equal(generateEquipmentLoot("2014").ruleset, "2014");
    assert.equal(generateEquipmentLoot("2024").ruleset, "2024");
  });
});

describe("generateEquipmentLoot never drops a mount or vehicle", () => {
  for (const [ruleset, find] of [["2014", findEquipment], ["2024", findEquipment2024]] as const) {
    test(`${ruleset}: 300 rolls`, () => {
      const excluded = new Set(lootTables().equipmentExcludedCategories);
      for (let i = 0; i < 300; i++) {
        const { name } = generateEquipmentLoot(ruleset);
        const entry = find(name) as { category?: { name: string }; equipment_category?: { name: string } };
        const category = entry.category?.name ?? entry.equipment_category?.name;
        assert.ok(category && !excluded.has(category), `${name} (${category})`);
      }
    });
  }
});

describe("generateEquipmentLoot with ruleset: \"2014\"", () => {
  test("always returns a real cached 2014 equipment name", () => {
    for (let i = 0; i < 50; i++) {
      const result = generateEquipmentLoot("2014");
      assert.ok(EQUIPMENT_NAMES.has(result.name), `${result.name} should be cached 2014 equipment`);
      assert.equal(result.ruleset, "2014");
    }
  });
});

describe("lootCreature", () => {
  afterEach(() => mock.restoreAll());
  const high = () => mock.method(Math, "random", () => 0.99); // dice at max, magic-item roll misses

  test("a goblin drops the weapons it attacks with, their ammunition and the armor it wears", () => {
    high();
    const loot = lootCreature(findMonster("goblin"));
    assert.deepEqual(loot.items.map(i => i.name).sort(), ["Arrows (20)", "Leather Armor", "Scimitar", "Shield", "Shortbow"]);
    assert.ok(loot.items.every(i => i.ruleset === "2024" && EQUIPMENT_NAMES_2024.has(i.name)));
  });

  test("an attack named after something that isn't a weapon or armor drops no gear", () => {
    high();
    const bard = { name: "Satyr Piper", type: "fey", challenge_rating: 1, armor_class: [{}], actions: [{ name: "Horn" }, { name: "Flute" }, { name: "Rope" }] };
    assert.deepEqual(lootCreature(bard), { creature: "Satyr Piper", items: [], gp: 0 });
  });

  test("a beast carries nothing, not even by luck", () => {
    mock.method(Math, "random", () => 0);
    assert.deepEqual(lootCreature(findMonster("wolf")), { creature: "Wolf", items: [], gp: 0 });
  });

  test("a bandit drops a 2024 Light Crossbow and its bolts", () => {
    high();
    const names = lootCreature(findMonster("bandit")).items.map(i => i.name);
    assert.ok(names.includes("Light Crossbow") && names.includes("Bolts (20)"), names.join(", "));
  });

  test("a weapon named the 2014 way round still matches (Crossbow, Heavy -> Heavy Crossbow)", () => {
    high();
    const raw = { name: "Arbalester", type: "humanoid", challenge_rating: 1, armor_class: [{}], actions: [{ name: "Crossbow, Heavy" }] };
    assert.deepEqual(lootCreature(raw).items.map(i => i.name).sort(), ["Bolts (20)", "Heavy Crossbow"]);
  });

  test("coins grow with challenge rating", () => {
    high();
    assert.equal(lootCreature(findMonster("goblin")).gp, 3); // CR 1/4: 1d6 x 0.5 gp
    assert.equal(lootCreature(findMonster("bandit-captain")).gp, 18); // CR 2: 3d6 gp
    assert.equal(lootCreature(findMonster("gladiator")).gp, 42); // CR 5: 7d6 gp
  });

  test("a Pistol or Musket drops firearm bullets, a Sling drops sling bullets", () => {
    assert.equal(ammunitionFor("Pistol"), "Bullets, Firearm (10)");
    assert.equal(ammunitionFor("Musket"), "Bullets, Firearm (10)");
    assert.equal(ammunitionFor("Sling"), "Bullets, Sling (20)");
    assert.ok(EQUIPMENT_NAMES_2024.has("Bullets, Firearm (10)"));
  });

  test("a coin carrier can carry a magic item", () => {
    mock.method(Math, "random", () => 0);
    const magic = lootCreature(findMonster("gladiator")).items.filter(i => i.rarity);
    assert.equal(magic.length, 1);
    assert.ok(MAGIC_ITEM_NAMES_2024.has(magic[0].name));
    assert.equal(magic[0].ruleset, "2024");
  });

  describe("trinkets", () => {
    const ghoul = { name: "Ghoul", type: "undead", challenge_rating: 1, armor_class: [{}], actions: [{ name: "Bite" }, { name: "Claws" }] };

    test("an empty non-beast body can carry one trinket from the table, and no coins", () => {
      mock.method(Math, "random", () => 0.2); // under trinketChance
      const loot = lootCreature(ghoul);
      assert.equal(loot.gp, 0);
      assert.equal(loot.items.length, 1);
      assert.ok(lootTables().trinkets.includes(loot.items[0].name), loot.items[0].name);
      assert.equal(loot.items[0].trinket, true);
      assert.equal(lootLine(loot), `Ghoul carried: ${loot.items[0].name}`);
    });

    test("a missed roll leaves the body empty", () => {
      mock.method(Math, "random", () => 0.25);
      assert.deepEqual(lootCreature(ghoul), { creature: "Ghoul", items: [], gp: 0 });
    });

    test("a swarm never carries one", () => {
      mock.method(Math, "random", () => 0);
      assert.deepEqual(lootCreature({ ...ghoul, name: "Swarm of Rats", type: "swarm of Tiny beasts" }).items, []);
    });

    test("a body with gear or coins never gets one", () => {
      mock.method(Math, "random", () => 0);
      for (const name of ["goblin", "gladiator"]) assert.ok(lootCreature(findMonster(name)).items.every(i => !i.trinket), name);
      const coinsOnly = lootCreature({ ...ghoul, type: "humanoid" });
      assert.ok(coinsOnly.gp > 0 && coinsOnly.items.every(i => !i.trinket));
    });
  });
});

describe("lore/loot-tables.json", () => {
  const { creatureCoins, rarityWeightsByTier } = lootTables();

  test("at least 40 unique trinkets", () => {
    const { trinkets } = lootTables();
    assert.ok(new Set(trinkets).size >= 40 && new Set(trinkets).size === trinkets.length);
  });

  test("every coin row's dice parse", () => {
    for (const row of creatureCoins) assert.doesNotThrow(() => parseNotation(row.dice), row.dice);
  });

  test("coin averages strictly increase, never more than 2.5x a step", () => {
    const avg = (r: (typeof creatureCoins)[number]) => parseNotation(r.dice).count * 3.5 * r.multiplier;
    for (let i = 1; i < creatureCoins.length; i++) {
      const [lo, hi] = [avg(creatureCoins[i - 1]), avg(creatureCoins[i])];
      assert.ok(creatureCoins[i].minCR > creatureCoins[i - 1].minCR);
      assert.ok(hi > lo && hi / lo <= 2.5, `CR ${creatureCoins[i].minCR}: ${lo} -> ${hi}`);
    }
  });

  test("the rarity tiers cover levels 1-20", () => {
    assert.deepEqual(rarityWeightsByTier.map(t => t.maxLevel), [4, 10, 16, 20]);
  });

  test("hoard dice parse, its tiers cover levels 1-20, and every valuable value has descriptions", () => {
    const { hoard } = lootTables();
    for (const dice of [...Object.values(hoard.valuableCount), ...Object.values(hoard.magicItemCount), ...hoard.tiers.flatMap(t => Object.values(t.coins).map(c => c.dice))]) {
      assert.doesNotThrow(() => parseNotation(dice), dice);
    }
    assert.deepEqual(hoard.tiers.map(t => t.maxLevel), [4, 10, 16, 20]);
    for (const value of hoard.tiers.flatMap(t => t.valuableValues)) assert.ok(hoard.valuables[value]?.length >= 5, `${value} gp`);
  });
});

describe("generateHoard", () => {
  const { hoard: table } = lootTables();
  const LEVELS = [1, 5, 11, 17];

  test("a given size is kept, an omitted one is rolled", () => {
    assert.deepEqual([generateHoard(3, { size: "hoard" }).size, generateHoard(3, { size: "hoard" }).sizeRolled], ["hoard", false]);
    const rolled = generateHoard(3);
    assert.ok(HOARD_SIZES.includes(rolled.size) && rolled.sizeRolled);
    assert.equal(generateHoard(3, {}, () => 0).size, "pocket");
    assert.equal(generateHoard(3, {}, () => 0.999).size, "legendary");
    assert.throws(() => generateHoard(0), /partyLevel must be between 1 and 20/);
  });

  test("coins run from all ones to all sixes of the table's dice for each tier and size", () => {
    for (const level of LEVELS) {
      const tier = table.tiers.find(t => level <= t.maxLevel)!;
      for (const size of HOARD_SIZES) {
        const { dice, multiplier } = tier.coins[size];
        const { count } = parseNotation(dice);
        assert.equal(generateHoard(level, { size }, () => 0).gp, count * multiplier, `level ${level} ${size} low`);
        assert.equal(generateHoard(level, { size }, () => 0.999).gp, count * 6 * multiplier, `level ${level} ${size} high`);
      }
    }
  });

  test("valuables have the tier's values, a table description, and a (N gp) name, unrepeated where the value allows", () => {
    for (const level of LEVELS) {
      const allowed = table.tiers.find(t => level <= t.maxLevel)!.valuableValues;
      for (let i = 0; i < 5; i++) {
        const { valuables } = generateHoard(level, { size: "legendary" });
        for (const v of valuables) {
          assert.ok(allowed.includes(v.gp), `${v.gp} at level ${level}`);
          assert.ok(v.name.endsWith(` (${v.gp} gp)`), v.name);
          assert.ok(table.valuables[v.gp].includes(v.name.replace(/ \(\d+ gp\)$/, "")), v.name);
        }
        for (const value of allowed) {
          const names = valuables.filter(v => v.gp === value).map(v => v.name);
          assert.equal(new Set(names).size, Math.min(names.length, table.valuables[value].length));
        }
      }
    }
  });

  test("a pocket can hold nothing but coins", () => {
    const pocket = generateHoard(1, { size: "pocket" }, () => 0);
    assert.deepEqual([pocket.gp, pocket.valuables, pocket.items], [3, [], []]);
  });

  test("magic item counts follow the table's dice", () => {
    assert.equal(generateHoard(1, { size: "legendary" }, () => 0).items.length, 3);
    assert.equal(generateHoard(1, { size: "legendary" }, () => 0.999).items.length, 6);
    assert.equal(generateHoard(1, { size: "stash" }, () => 0.999).items.length, 2);
    assert.equal(generateHoard(1, { size: "pocket" }, () => 0.999).items.length, 1);
    for (const item of generateHoard(12, { size: "hoard" }).items) assert.ok(MAGIC_ITEM_NAMES_2024.has(item.name), item.name);
  });

  test("hoardLine shows size, coins, valuables and items", () => {
    const line = hoardLine({
      size: "stash",
      sizeRolled: true,
      gp: 85,
      valuables: [{ name: "A jade hairpin carved as a coiled river eel (25 gp)" }],
      items: [{ name: "Spell Scroll", rarity: "Common", spell: "Sleep" }],
    }, "Thorn");
    assert.equal(line, "Stash (rolled): 85 gp; A jade hairpin carved as a coiled river eel (25 gp); Spell Scroll (common magic item, Sleep) → Thorn");
    assert.equal(hoardLine({ size: "hoard", sizeRolled: false, gp: 0, valuables: [], items: [] }), "Hoard: nothing of value");
  });
});

describe("magic items lean toward what the party can use", () => {
  test("magicItemUse reads a 2024 magic item's base weapon, armor and attunement classes", () => {
    assert.deepEqual(magicItemUse("Longsword of Life Stealing"), { weapon: { name: "Longsword", martial: true } });
    assert.deepEqual(magicItemUse("Dagger (+1)"), { weapon: { name: "Dagger", martial: false } });
    assert.deepEqual(magicItemUse("Plate Armor (+1)"), { armor: "heavy" });
    assert.deepEqual(magicItemUse("Shield (+1)"), { armor: "shield" });
    assert.deepEqual(magicItemUse("Robe of the Archmagi"), { classes: ["Sorcerer", "Warlock", "Wizard"] });
    assert.ok(magicItemUse("Wand of Fireballs")!.classes!.includes("Ranger"), "a Spellcaster item attunes to every caster");
    assert.equal(magicItemUse("Bag of Holding"), undefined);
    assert.equal(magicItemUse("Belt of Dwarvenkind"), undefined, "a non-class attunement limit is no limit");
  });

  test("useProfile reads weapon and armor lines; canUse needs one member to meet every limit", () => {
    const warlock = useProfile({
      characterClass: "Warlock",
      proficiencies: ["Weapon Proficiencies: Simple weapons", "Weapon Proficiencies: Martial weapons (Hex Warrior)", "Armor Training: Light armor", "Armor Training: Medium armor and Shields", "Arcana", "Tool Proficiencies: Thieves' Tools"],
    });
    assert.deepEqual(warlock, { characterClass: "warlock", weapons: ["simple", "martial"], armor: ["light", "medium", "shield"] });
    const named = useProfile({ characterClass: "Rogue", proficiencies: ["Weapon Proficiencies: Longswords, Rapiers"] });
    assert.deepEqual(named.weapons.sort(), ["longsword", "rapier"]);
    assert.ok(canUse(named, magicItemUse("Longsword of Life Stealing")));
    assert.ok(!canUse(named, magicItemUse("Plate Armor (+1)")));
    assert.ok(canUse(warlock, magicItemUse("Robe of the Archmagi")) && !canUse(named, magicItemUse("Robe of the Archmagi")));
    assert.ok(canUse(named, undefined));
  });

  const wizard = [{ characterClass: "Wizard", proficiencies: ["Weapon Proficiencies: Simple weapons"] } as Character];
  const wizardCanUse = (name: string) => canUse(useProfile(wizard[0]), magicItemUse(name));
  /** First roll 0.7 (Very Rare at level 20), then the given rolls, then 0.5 (the middle variant), so the tests can't fail by chance. */
  const veryRare = (...then: number[]) => { const rolls = [0.7, ...then]; return () => rolls.shift() ?? 0.5; };

  test("a party's usable items are clearly over-represented", () => {
    const n = 50;
    const rate = (party: Character[]) =>
      Array.from({ length: n }, (_, i) => generateMagicItemLoot(20, "2024", veryRare((i + 0.5) / n), party)).filter(item => {
        assert.equal(item.rarity, "Very Rare");
        return wizardCanUse(item.name);
      }).length / n;
    const without = rate([]);
    const withParty = rate(wizard);
    assert.ok(withParty > without + 0.1, `with party ${withParty}, without ${without}`);
  });

  test("an unusable item can still roll", () => {
    // The last Very Rare family (and its last variant) is a martial weapon the wizard can't use.
    const item = generateMagicItemLoot(20, "2024", veryRare(0.9999, 0.9999), wizard);
    assert.ok(!wizardCanUse(item.name), item.name);
  });

  test("the party weighs the same rolls: no party draws exactly as before", () => {
    const counting = () => { const r = { calls: 0, rng: () => (r.calls++, 0.3) }; return r; };
    const before = counting(), empty = counting(), withParty = counting();
    const a = generateMagicItemLoot(20, "2024", before.rng);
    assert.deepEqual(generateMagicItemLoot(20, "2024", empty.rng, []), a);
    generateMagicItemLoot(20, "2024", withParty.rng, wizard);
    assert.equal(before.calls, 3, "rarity, family, variant");
    assert.equal(empty.calls, 3);
    assert.equal(withParty.calls, 3);
  });

  test("an omitted partyLevel is the party's rounded average, and needs a party", () => {
    assert.equal(averagePartyLevel([{ level: 3 }, { level: 4 }] as Character[]), 4);
    assert.equal(averagePartyLevel([{ level: 5 }, {}] as Character[]), 3);
    assert.deepEqual(campaignParty(null), []);
    assert.throws(() => averagePartyLevel([]), /pass partyLevel/);
  });
});

describe("loot picks for recentPicks", () => {
  test("a hoard skips recently picked valuables while others are left, and reports bare descriptions", () => {
    const first = generateHoard(5, { size: "legendary" }, () => 0.3);
    const recent = valuablePicks(first).map(p => p.value);
    assert.ok(recent.length > 0 && recent.every(v => !/\(\d+ gp\)$/.test(v)));
    const second = generateHoard(5, { size: "legendary", recent }, () => 0.3);
    const names = valuablePicks(second).map(p => p.value);
    second.valuables.forEach((v, i) => {
      // A recent one only when its value's every description is recent or already in this pile.
      const group = lootTables().hoard.valuables[v.gp];
      assert.ok(!recent.includes(names[i]) || group.every(d => recent.includes(d) || names.includes(d)), names[i]);
    });
  });

  test("only trinkets are remembered from a search", () => {
    assert.deepEqual(trinketPicks([{ name: "Longsword" }, { name: "a bent spoon", trinket: true }]).map(p => p.value), ["a bent spoon"]);
  });
});
