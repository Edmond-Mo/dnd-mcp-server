import "./testDataDir.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  findClass2024,
  findSpecies2024,
  findFeat2024,
  findBackground2024,
  findArmor2024,
  findWeapon2024,
  weaponProfile,
  findEquipment2024,
  findSpell2024,
  findSubclass2024,
  findMagicItem2024,
  abilityKeyFromName,
  parseSpeedFeet,
  parseArmorClassDisplay,
  parseUnarmoredDefenseAbilities,
  parseCoreTraitsTable,
  parseSkillChoice,
  parseEquipmentChoice,
  parseSizeCategory,
  findSpeciesHPTrait,
  parseHPIncreaseTrait,
  parseFeatAbilityIncrease,
  splitEquipmentItems,
  SKILL_NAMES,
  listClasses2024,
  listSpecies2024,
  listFeats2024,
  listBackgrounds2024,
  listWeapons2024,
  listSubclasses2024,
  listMagicItems2024,
} from "./srd2024.js";
import { parseNotation } from "./dice.js";
import { readHomebrew, srdFileFor } from "./srd.js";
import { itemMechanics, itemMechanicsSchema, mergeMechanics, wornArmor } from "./srd2024.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const srd2024Dir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../srd2024",
);

describe("findClass2024", () => {
  test("returns the cached class data", () => {
    const fighter = findClass2024("Fighter") as { name: string; hit_dice: string };
    assert.equal(fighter.name, "Fighter");
    assert.equal(fighter.hit_dice, "D10");
  });

  test("is case-insensitive", () => {
    const fighter = findClass2024("fIGHTER") as { name: string };
    assert.equal(fighter.name, "Fighter");
  });

  test("throws for an unknown class", () => {
    assert.throws(() => findClass2024("Nonexistent Class"), /not found/);
  });
});

describe("findSpecies2024", () => {
  test("returns the cached species data", () => {
    const elf = findSpecies2024("Elf") as { name: string };
    assert.equal(elf.name, "Elf");
  });

  test("tolerates a small typo via fuzzy matching", () => {
    const dragonborn = findSpecies2024("Dragonbron") as { name: string };
    assert.equal(dragonborn.name, "Dragonborn");
  });

  test("throws for an unknown species", () => {
    assert.throws(() => findSpecies2024("Nonexistent Species"), /not found/);
  });
});

describe("findFeat2024", () => {
  test("returns the cached feat data", () => {
    const feat = findFeat2024("Alert") as { name: string };
    assert.equal(feat.name, "Alert");
  });

  test("throws for an unknown feat", () => {
    assert.throws(() => findFeat2024("Nonexistent Feat"), /not found/);
  });
});

describe("findBackground2024", () => {
  test("returns the cached background data", () => {
    const background = findBackground2024("Acolyte") as { name: string };
    assert.equal(background.name, "Acolyte");
  });

  test("throws for an unknown background", () => {
    assert.throws(() => findBackground2024("Nonexistent Background"), /not found/);
  });
});

describe("findArmor2024", () => {
  test("returns the cached armor data", () => {
    const armor = findArmor2024("Leather Armor") as { name: string };
    assert.equal(armor.name, "Leather Armor");
  });

  test("throws for unknown armor", () => {
    assert.throws(() => findArmor2024("Nonexistent Armor"), /not found/);
  });
});

describe("findWeapon2024", () => {
  test("returns the cached weapon data with usable damage dice notation", () => {
    const dagger = findWeapon2024("Dagger") as { name: string; damage_dice: string };
    assert.equal(dagger.name, "Dagger");
    assert.equal(dagger.damage_dice, "1d4");
    // Confirms the field is directly usable as dice.ts notation, not just dice-shaped text.
    assert.doesNotThrow(() => parseNotation(dagger.damage_dice));
  });

  test("resolves a missing hyphen via fuzzy matching", () => {
    const longsword = findWeapon2024("Long Sword") as { name: string };
    assert.equal(longsword.name, "Longsword");
  });

  test("throws for an unknown weapon", () => {
    assert.throws(() => findWeapon2024("Nonexistent Weapon"), /not found/);
  });
});

describe("weaponProfile magic weapons", () => {
  test("a 2024 magic weapon rolls its base weapon's dice, with the bonus from its name", () => {
    const flameTongue = weaponProfile("Flame Tongue Longsword");
    assert.deepEqual(flameTongue.damage, [{ dice: "1d8", type: "slashing" }]);
    assert.equal(flameTongue.bonus, 0);
    assert.equal(weaponProfile("Battleaxe (+1)").bonus, 1);
  });

  test("a magic name plus baseWeapon finds the 2024 variant; without one it asks for a base", () => {
    assert.equal(weaponProfile("Flame Tongue", { baseWeapon: "Longsword" }).name, "Flame Tongue Longsword");
    assert.throws(() => weaponProfile("Flame Tongue"), /no damage dice of its own: give the inventory item a baseWeapon/);
    assert.deepEqual(weaponProfile("Weapon, +2", { baseWeapon: "Rapier" }), { name: "Weapon, +2 (Rapier)", damage: [{ dice: "1d8", type: "piercing" }], finesse: true, ranged: false, bonus: 2, mastery: { name: "Vex", weapon: "Rapier" } });
    assert.equal(weaponProfile("Weapon, +1, +2, or +3", { baseWeapon: "Longsword" }).bonus, 0);
  });
});

describe("findEquipment2024", () => {
  test("returns the cached general equipment data", () => {
    // 2024 tool names embed their cost tier, e.g. "Calligrapher's Supplies (10 GP)".
    const item = findEquipment2024("Calligrapher's Supplies (10 GP)") as { name: string };
    assert.equal(item.name, "Calligrapher's Supplies (10 GP)");
  });

  test("throws for unknown equipment", () => {
    assert.throws(() => findEquipment2024("Nonexistent Gear"), /not found/);
  });
});

describe("findSpell2024", () => {
  test("returns the cached spell data", () => {
    const fireball = findSpell2024("Fireball") as { name: string; level: number; school: { name: string } };
    assert.equal(fireball.name, "Fireball");
    assert.equal(fireball.level, 3);
    assert.equal(fireball.school.name, "Evocation");
  });

  test("is case-insensitive", () => {
    const fireball = findSpell2024("fireball") as { name: string };
    assert.equal(fireball.name, "Fireball");
  });

  test("throws for an unknown spell", () => {
    assert.throws(() => findSpell2024("Nonexistent Spell"), /not found/);
  });
});

describe("findSubclass2024", () => {
  test("returns the cached subclass data", () => {
    const champion = findSubclass2024("Champion") as {
      name: string;
      subclass_of: { name: string };
    };
    assert.equal(champion.name, "Champion");
    assert.equal(champion.subclass_of.name, "Fighter");
  });

  test("throws for an unknown subclass", () => {
    assert.throws(() => findSubclass2024("Nonexistent Subclass"), /not found/);
  });
});

describe("findMagicItem2024", () => {
  test("returns the cached magic item data", () => {
    const orb = findMagicItem2024("Dragon Orb") as { name: string; rarity: { name: string } };
    assert.equal(orb.name, "Dragon Orb");
    assert.equal(orb.rarity.name, "Artifact");
  });

  test("is case-insensitive", () => {
    const orb = findMagicItem2024("dragon orb") as { name: string };
    assert.equal(orb.name, "Dragon Orb");
  });

  test("resolves a parenthesized name", () => {
    const armor = findMagicItem2024("Adamantine Armor (Breastplate)") as { name: string };
    assert.equal(armor.name, "Adamantine Armor (Breastplate)");
  });

  test("throws for an unknown magic item", () => {
    assert.throws(() => findMagicItem2024("Nonexistent Artifact"), /not found/);
  });
});

describe("list helpers", () => {
  test("listClasses2024 returns 12 base classes", () => {
    assert.equal(listClasses2024().length, 12);
  });

  test("listSpecies2024 returns 9 species", () => {
    assert.equal(listSpecies2024().length, 9);
  });

  test("listFeats2024 returns 17 feats", () => {
    assert.equal(listFeats2024().length, 17);
  });

  test("listBackgrounds2024 returns 4 backgrounds", () => {
    assert.equal(listBackgrounds2024().length, 4);
  });

  test("listWeapons2024 returns 38 weapons", () => {
    // Only the cached SRD: a developer's own homebrew weapons in data/ must not break the count.
    const homebrew = new Set([...readHomebrew("equipment"), ...readHomebrew("magic-items")].map(e => e.name));
    assert.equal(listWeapons2024().filter(name => !homebrew.has(name)).length, 38);
  });

  test("listSubclasses2024 returns 12 subclasses", () => {
    assert.equal(listSubclasses2024().length, 12);
  });

  test("listMagicItems2024 returns 760 magic items, each with a name and rarity", () => {
    const items = listMagicItems2024().filter(i => !i.homebrew);
    assert.equal(items.length, 760);
    const orb = items.find(i => i.name === "Dragon Orb");
    assert.deepEqual(orb, { name: "Dragon Orb", rarity: "Artifact" });
  });

  test("listMagicItems2024 rarities are all real SRD rarity tiers, no stray 'Varies' value", () => {
    const validRarities = new Set(["Common", "Uncommon", "Rare", "Very Rare", "Legendary", "Artifact"]);
    for (const item of listMagicItems2024().filter(i => !i.homebrew)) {
      assert.ok(validRarities.has(item.rarity), `${item.rarity} should be a real SRD rarity`);
    }
  });

  test("listMagicItems2024 has the SRD's one Common and one Artifact item", () => {
    const items = listMagicItems2024().filter(i => !i.homebrew);
    const common = items.filter(i => i.rarity === "Common");
    const artifact = items.filter(i => i.rarity === "Artifact");
    assert.equal(common.length, 1);
    assert.equal(artifact.length, 1);
    assert.ok(common.some(i => i.name === "Potion of Climbing"));
    assert.ok(artifact.some(i => i.name === "Dragon Orb"));
  });
});

describe("abilityKeyFromName", () => {
  test("maps full ability names to keys", () => {
    assert.equal(abilityKeyFromName("Strength"), "str");
    assert.equal(abilityKeyFromName("Dexterity"), "dex");
    assert.equal(abilityKeyFromName("Constitution"), "con");
    assert.equal(abilityKeyFromName("Intelligence"), "int");
    assert.equal(abilityKeyFromName("Wisdom"), "wis");
    assert.equal(abilityKeyFromName("Charisma"), "cha");
  });

  test("is case-insensitive and trims whitespace", () => {
    assert.equal(abilityKeyFromName(" strength "), "str");
  });

  test("throws for an unknown ability name", () => {
    assert.throws(() => abilityKeyFromName("Luck"), /Unknown ability name/);
  });
});

describe("parseFeatAbilityIncrease", () => {
  test("detects a single fixed eligible ability (Great Weapon Master)", () => {
    const result = parseFeatAbilityIncrease([
      { desc: "Increase your Strength score by 1, to a maximum of 20." },
      { desc: "Some other benefit." },
    ]);
    assert.deepEqual(result, { abilities: ["str"], requiresSavingThrowGap: false });
  });

  test("detects a two-ability choice (Athlete)", () => {
    const result = parseFeatAbilityIncrease([
      { desc: "Increase your Strength or Dexterity score by 1, to a maximum of 20." },
    ]);
    assert.deepEqual(result, { abilities: ["str", "dex"], requiresSavingThrowGap: false });
  });

  test("detects a three-ability choice (Elemental Adept)", () => {
    const result = parseFeatAbilityIncrease([
      { desc: "Increase your Intelligence, Wisdom, or Charisma score by 1, to a maximum of 20." },
    ]);
    assert.deepEqual(result, { abilities: ["int", "wis", "cha"], requiresSavingThrowGap: false });
  });

  test("detects Resilient's saving-throw-gap phrasing", () => {
    const result = parseFeatAbilityIncrease([
      {
        desc: "Choose one ability in which you lack saving throw proficiency. Increase the chosen ability score by 1, to a maximum of 20.",
      },
      { desc: "You gain saving throw proficiency with the chosen ability." },
    ]);
    assert.deepEqual(result, { abilities: [], requiresSavingThrowGap: true });
  });

  test("detects an Epic Boon's any-ability +1 and its cap of 30", () => {
    const result = parseFeatAbilityIncrease([{ desc: "Increase one ability score of your choice by 1, to a maximum of 30." }]);
    assert.deepEqual(result, { abilities: ["str", "dex", "con", "int", "wis", "cha"], requiresSavingThrowGap: false, max: 30 });
  });

  test("returns null for a feat with no ability score increase", () => {
    const result = parseFeatAbilityIncrease([
      { desc: "When you roll Initiative, you can add your Proficiency Bonus to the roll." },
    ]);
    assert.equal(result, null);
  });
});

describe("parseSpeedFeet", () => {
  test("extracts the leading integer", () => {
    assert.equal(parseSpeedFeet("30 feet"), 30);
    assert.equal(parseSpeedFeet("25 feet"), 25);
  });

  test("throws for an unparseable desc", () => {
    assert.throws(() => parseSpeedFeet("fast"), /Could not parse speed/);
  });
});

describe("parseArmorClassDisplay", () => {
  test("parses a flat AC with no dex bonus", () => {
    assert.deepEqual(parseArmorClassDisplay("18"), { base: 18, dexBonus: false });
  });

  test("parses an unlimited dex bonus", () => {
    assert.deepEqual(parseArmorClassDisplay("11 + Dex modifier"), {
      base: 11,
      dexBonus: true,
    });
  });

  test("parses a capped dex bonus", () => {
    assert.deepEqual(parseArmorClassDisplay("14 + Dex modifier (max 2)"), {
      base: 14,
      dexBonus: true,
      maxBonus: 2,
    });
  });

  test("parses every real cached armor entry without throwing", () => {
    const armorDir = path.join(srd2024Dir, "armor");
    const files = fs.readdirSync(armorDir).filter(f => f.endsWith(".json"));
    assert.equal(files.length, 13);
    for (const file of files) {
      const data = JSON.parse(
        fs.readFileSync(path.join(armorDir, file), "utf-8"),
      ) as { ac_display: string };
      const parsed = parseArmorClassDisplay(data.ac_display);
      assert.ok(parsed.base > 0, `${file}: expected a positive base AC`);
    }
  });
});

function coreTraitsDescs(): Array<{ name: string; desc: string }> {
  const classesDir = path.join(srd2024Dir, "classes");
  return fs
    .readdirSync(classesDir)
    .filter(f => f.endsWith(".json"))
    .map(file => {
      const data = JSON.parse(
        fs.readFileSync(path.join(classesDir, file), "utf-8"),
      ) as { name: string; features: Array<{ feature_type: string; desc: string }> };
      const table = data.features.find(f => f.feature_type === "CORE_TRAITS_TABLE");
      if (!table) {
        throw new Error(`${file}: no CORE_TRAITS_TABLE feature`);
      }
      return { name: data.name, desc: table.desc };
    });
}

describe("parseUnarmoredDefenseAbilities", () => {
  test("parses Barbarian's dex + con", () => {
    assert.deepEqual(
      parseUnarmoredDefenseAbilities(
        "While you aren't wearing any armor, your base Armor Class equals 10 plus your Dexterity and Constitution modifiers. You can use a Shield and still gain this benefit.",
      ),
      ["dex", "con"],
    );
  });

  test("parses Monk's dex + wis", () => {
    assert.deepEqual(
      parseUnarmoredDefenseAbilities(
        "While you aren't wearing armor or wielding a Shield, your base Armor Class equals 10 plus your Dexterity and Wisdom modifiers.",
      ),
      ["dex", "wis"],
    );
  });

  test("throws for an unparseable desc", () => {
    assert.throws(
      () => parseUnarmoredDefenseAbilities("something unrelated"),
      /Could not parse Unarmored Defense abilities/,
    );
  });
});

describe("parseCoreTraitsTable", () => {
  test("parses every real cached class's table into the expected rows", () => {
    const tables = coreTraitsDescs();
    assert.equal(tables.length, 12);
    for (const { name, desc } of tables) {
      const table = parseCoreTraitsTable(desc);
      assert.ok(table["Hit Point Die"], `${name}: expected a Hit Point Die row`);
      assert.ok(table["Saving Throw Proficiencies"], `${name}: expected saving throws`);
      assert.ok(table["Skill Proficiencies"], `${name}: expected skill proficiencies`);
      assert.ok(table["Starting Equipment"], `${name}: expected starting equipment`);
    }
  });
});

describe("parseSkillChoice", () => {
  test("parses every real cached class's skill choice without an unmatched skill", () => {
    for (const { name, desc } of coreTraitsDescs()) {
      const table = parseCoreTraitsTable(desc);
      const choice = parseSkillChoice(table["Skill Proficiencies"]);
      assert.ok(choice.count >= 1, `${name}: expected a positive count`);
      assert.ok(choice.options.length >= choice.count, `${name}: not enough options`);
      for (const option of choice.options) {
        assert.ok(
          (SKILL_NAMES as readonly string[]).includes(option),
          `${name}: "${option}" is not a canonical skill name`,
        );
      }
    }
  });

  test('parses "Choose any N skills" (Bard) as all 18 canonical skills', () => {
    const choice = parseSkillChoice("Choose any 3 skills");
    assert.equal(choice.count, 3);
    assert.equal(choice.options.length, 18);
  });

  test("tolerates whitespace-corrupted skill names (e.g. Wizard's cached \"In sight\")", () => {
    const choice = parseSkillChoice("Choose 2: Arcana, History, In sight, Nature");
    assert.deepEqual(choice.options, ["Arcana", "History", "Insight", "Nature"]);
  });

  test("throws for an unrecognized skill", () => {
    assert.throws(() => parseSkillChoice("Choose 1: Juggling"), /Unknown skill/);
  });
});

describe("parseEquipmentChoice", () => {
  test("parses every real cached class's and background's equipment choice", () => {
    for (const { name, desc } of coreTraitsDescs()) {
      const table = parseCoreTraitsTable(desc);
      const options = parseEquipmentChoice(table["Starting Equipment"]);
      assert.ok(Object.keys(options).length >= 2, `${name}: expected at least 2 options`);
    }

    const backgroundsDir = path.join(srd2024Dir, "backgrounds");
    for (const file of fs.readdirSync(backgroundsDir).filter(f => f.endsWith(".json"))) {
      const data = JSON.parse(
        fs.readFileSync(path.join(backgroundsDir, file), "utf-8"),
      ) as { name: string; benefits: Array<{ type: string; desc: string }> };
      const benefit = data.benefits.find(b => b.type === "equipment")!;
      const options = parseEquipmentChoice(benefit.desc);
      assert.deepEqual(Object.keys(options), ["A", "B"], `${data.name}: expected A/B options`);
    }
  });

  test("parses a three-way class equipment choice (Fighter)", () => {
    const options = parseEquipmentChoice(
      "Choose A, B, or C: (A) Chain Mail, Greatsword, Flail, 8 Javelins, Dungeoneer's Pack, and 4 GP; (B) Studded Leather Armor, Scimitar, Shortsword, Longbow, 20 Arrows, Quiver, Dungeoneer's Pack, and 11 GP; or (C) 155 GP",
    );
    assert.deepEqual(Object.keys(options), ["A", "B", "C"]);
    assert.equal(options.C, "155 GP");
  });

  test("parses a markdown-bold-wrapped background choice", () => {
    const options = parseEquipmentChoice(
      "*Choose A or B:* (A) Calligrapher's Supplies, Book (prayers), Holy Symbol, Parchment (10 sheets), Robe, 8 GP; or (B) 50 GP",
    );
    assert.deepEqual(options, {
      A: "Calligrapher's Supplies, Book (prayers), Holy Symbol, Parchment (10 sheets), Robe, 8 GP",
      B: "50 GP",
    });
  });

  test("throws for unparseable text", () => {
    assert.throws(() => parseEquipmentChoice("nothing to see here"), /Could not parse/);
  });
});

function speciesTraits(): Array<{ name: string; traits: Array<{ name: string; desc: string }> }> {
  const speciesDir = path.join(srd2024Dir, "species");
  return fs
    .readdirSync(speciesDir)
    .filter(f => f.endsWith(".json"))
    .map(file => {
      const data = JSON.parse(fs.readFileSync(path.join(speciesDir, file), "utf-8")) as {
        name: string;
        traits: Array<{ name: string; desc: string }>;
      };
      return { name: data.name, traits: data.traits };
    });
}

describe("findSpeciesHPTrait", () => {
  test("finds Dwarf's Dwarven Toughness trait", () => {
    const dwarf = speciesTraits().find(s => s.name === "Dwarf")!;
    const trait = findSpeciesHPTrait(dwarf.traits);
    assert.equal(trait?.name, "Dwarven Toughness");
  });

  test("every other real cached species has no HP-increasing trait", () => {
    for (const { name, traits } of speciesTraits()) {
      if (name === "Dwarf") {
        continue;
      }
      assert.equal(findSpeciesHPTrait(traits), undefined, `${name}: expected no HP trait`);
    }
  });
});

const EXPECTED_SIZE_BY_SPECIES: Record<string, string | undefined> = {
  Dragonborn: "Medium",
  Dwarf: "Medium",
  Elf: "Medium",
  Gnome: "Small",
  Goliath: "Medium",
  Halfling: "Small",
  Human: undefined,
  Orc: "Medium",
  Tiefling: undefined,
};

describe("parseSizeCategory", () => {
  test("extracts \"Small\" from Halfling's SIZE trait", () => {
    const halfling = speciesTraits().find(s => s.name === "Halfling")!;
    const sizeTrait = halfling.traits.find(t => t.name === "Size")!;
    assert.equal(parseSizeCategory(sizeTrait.desc), "Small");
  });

  test("parses every real cached species to its expected value (undefined for a dual-choice size)", () => {
    const all = speciesTraits();
    assert.equal(all.length, 9);
    for (const { name, traits } of all) {
      const sizeTrait = traits.find(t => t.name === "Size");
      assert.ok(sizeTrait, `${name}: expected a Size trait`);
      assert.ok(name in EXPECTED_SIZE_BY_SPECIES, `${name}: no expectation recorded -- update EXPECTED_SIZE_BY_SPECIES`);
      assert.equal(parseSizeCategory(sizeTrait!.desc), EXPECTED_SIZE_BY_SPECIES[name], `${name}: unexpected size category`);
    }
  });

  test("returns undefined, not \"Medium\", for Human's and Tiefling's dual-choice SIZE desc", () => {
    for (const name of ["Human", "Tiefling"]) {
      const species = speciesTraits().find(s => s.name === name)!;
      const sizeTrait = species.traits.find(t => t.name === "Size")!;
      assert.equal(parseSizeCategory(sizeTrait.desc), undefined);
    }
  });

  test("throws for a genuinely unparseable desc", () => {
    assert.throws(() => parseSizeCategory("6 feet tall"), /Could not parse size category/);
  });
});

describe("parseHPIncreaseTrait", () => {
  test("parses Dwarven Toughness's creation and per-level bonuses", () => {
    assert.deepEqual(
      parseHPIncreaseTrait(
        "Your Hit Point maximum increases by 1, and it increases by 1 again whenever you gain a level.",
      ),
      { atCreation: 1, perLevel: 1 },
    );
  });

  test("defaults perLevel to 0 when the trait grants no per-level increase", () => {
    assert.deepEqual(parseHPIncreaseTrait("Your Hit Point maximum increases by 2."), {
      atCreation: 2,
      perLevel: 0,
    });
  });

  test("throws for an unparseable desc", () => {
    assert.throws(() => parseHPIncreaseTrait("something unrelated"), /Could not parse HP increase/);
  });
});

describe("splitEquipmentItems", () => {
  test("splits an Oxford-comma 'and'-joined list", () => {
    assert.deepEqual(
      splitEquipmentItems("Chain Mail, Greatsword, Flail, 8 Javelins, Dungeoneer's Pack, and 4 GP"),
      ["Chain Mail", "Greatsword", "Flail", "8 Javelins", "Dungeoneer's Pack", "4 GP"],
    );
  });

  test("splits a plain comma-joined list with no trailing 'and'", () => {
    assert.deepEqual(
      splitEquipmentItems("Spear, Shortbow, 20 Arrows, Quiver, Traveler's Clothes, 14 GP"),
      ["Spear", "Shortbow", "20 Arrows", "Quiver", "Traveler's Clothes", "14 GP"],
    );
  });

  test("returns a single-item list unchanged", () => {
    assert.deepEqual(splitEquipmentItems("155 GP"), ["155 GP"]);
  });
});

describe("wornArmor", () => {
  test("SRD armor and the Shield carry their own AC", () => {
    assert.deepEqual(wornArmor("Plate Armor"), { name: "Plate Armor", ac_display: "18", shield: false });
    assert.deepEqual(wornArmor("Shield"), { name: "Shield", ac_display: "2", shield: true });
  });

  test("2024 magic armor uses its armor object, the +N left to itemMechanics", () => {
    assert.deepEqual(wornArmor("Leather Armor (+1)"), { name: "Leather Armor", ac_display: "11 + Dex modifier", shield: false });
    assert.deepEqual(wornArmor("Mithral Armor (Half Plate)"), { name: "Half Plate Armor", ac_display: "15 + Dex modifier (max 2)", shield: false });
    // The 2024 data files Shield (+1) under "heavy"; the armor's name is what makes it a shield.
    assert.equal(wornArmor("Shield (+2)")?.shield, true);
  });

  test("an any-armor magic item takes the copy's base; exact names only", () => {
    assert.equal(wornArmor("Mithral Armor", "Chain Mail")?.ac_display, "16");
    assert.equal(wornArmor("Armor, +1", "Plate Armor")?.name, "Plate Armor");
    assert.equal(wornArmor("Mithral Armor"), undefined);
    assert.equal(wornArmor("Mithral Armor", "Shield"), undefined);
    assert.equal(wornArmor("Plate"), undefined);
    assert.equal(wornArmor("Rope", "Plate Armor"), undefined);
    assert.equal(wornArmor("Ring of Protection", "Plate Armor"), undefined);
    assert.equal(wornArmor("Armor of Invulnerability", "Chain Shirt")?.ac_display, "13 + Dex modifier (max 2)");
  });
});

describe("itemMechanics", () => {
  test("built in for 2024 magic armor: slot and the name's +N", () => {
    assert.deepEqual(itemMechanics("Plate Armor (+3)"), { requires_attunement: false, slot: "armor", acBonus: 3 });
    assert.deepEqual(itemMechanics("Shield (+1)"), { requires_attunement: false, slot: "shield", acBonus: 1 });
    assert.equal(itemMechanics("Mithral Armor (Half Plate)")?.acBonus, undefined);
    assert.equal(itemMechanics("Demon Chain Mail")?.requires_attunement, true);
  });

  test("unknown or mundane names give undefined", () => {
    assert.equal(itemMechanics("Nonexistent Trinket"), undefined);
    assert.equal(itemMechanics("Plate Armor"), undefined);
  });

  test("the table overrides built-in values field by field", () => {
    assert.deepEqual(mergeMechanics({ slot: "armor", acBonus: 1, requires_attunement: false }, { requires_attunement: true, resistances: ["fire"] }), {
      slot: "armor",
      acBonus: 1,
      requires_attunement: true,
      resistances: ["fire"],
    });
    assert.equal(mergeMechanics(undefined, undefined), undefined);
  });

  test("the schema bounds every field and refuses unknown keys", () => {
    assert.ok(itemMechanicsSchema.safeParse({ slot: "accessory", savingThrowBonus: 1, abilityScores: { str: 19 }, resistances: ["fire"], charges: { max: 7 } }).success);
    for (const bad of [{ acBonus: 6 }, { acBonus: 1.5 }, { abilityScores: { str: 31 } }, { abilityScores: { luck: 3 } }, { resistances: ["Fire"] }, { resistances: ["holy"] }, { charges: { max: 0 } }, { acbonus: 1 }, { slot: "ring" }]) {
      assert.equal(itemMechanicsSchema.safeParse(bad).success, false, JSON.stringify(bad));
    }
  });

  test("magic-item-mechanics.json: every key is an SRD magic item and every value passes the schema", () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
    const table = JSON.parse(fs.readFileSync(path.join(root, "magic-item-mechanics.json"), "utf8")) as Record<string, unknown>;
    for (const [name, mechanics] of Object.entries(table)) {
      assert.ok(srdFileFor(path.join(root, "srd2024/magic-items"), name) ?? srdFileFor(path.join(root, "srd/magic-items"), name), `${name} is not an SRD magic item`);
      const parsed = itemMechanicsSchema.safeParse(mechanics);
      assert.ok(parsed.success, `${name}: ${parsed.success ? "" : parsed.error.message}`);
    }
  });
});
