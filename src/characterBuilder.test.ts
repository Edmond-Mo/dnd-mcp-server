import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  refreshArmorClass,
  withArmorRefresh,
  addItemFromCatalog,
  buildCharacterFromSRD,
  rollBuildOptions,
  arrangeForClass,
  pickPrimaryAbilities,
  rollLevelUps,
  rollWeaponMasteries,
  classFeatureProgressionsAtLevel,
  resolveLevelUp,
  levelUpTo,
  resolveHitDieSize,
  seedClassResource,
  type BuildCharacterOptions,
} from "./characterBuilder.js";
import { Character, type AbilityScores } from "./character.js";
import { listClasses2024 } from "./srd2024.js";
import { rollSpells } from "./spellcasting.js";

const baseOptions: BuildCharacterOptions = {
  name: "Test Elf Fighter",
  species: "Elf",
  class: "Fighter",
  background: "Acolyte",
  abilityScores: { str: 10, dex: 14, con: 13, int: 10, wis: 12, cha: 8 },
  abilityScoreIncrease: { int: 2, wis: 1 },
  skillProficiencies: ["Athletics", "Perception"],
  classEquipmentChoice: "B",
  backgroundEquipmentChoice: "A",
};

describe("buildCharacterFromSRD", () => {
  test("a background's chosen tool becomes the proficiency and replaces the (same as above) gear", () => {
    const built = buildCharacterFromSRD({ ...baseOptions, background: "Soldier", abilityScoreIncrease: { str: 2, con: 1 }, backgroundEquipmentChoice: "A", backgroundToolChoice: "Dice Set" });
    assert.ok(built.proficiencies?.includes("Dice Set"));
    assert.ok(!built.proficiencies?.some(p => /choose one kind/i.test(p)));
    assert.ok(built.inventory?.some(i => i.name === "Dice Set"));
    assert.ok(!built.inventory?.some(i => /same as above/i.test(i.name)));
  });

  test("a tool-choice background needs backgroundToolChoice, and a fixed-tool one refuses it", () => {
    assert.throws(() => buildCharacterFromSRD({ ...baseOptions, background: "Soldier", abilityScoreIncrease: { str: 2, con: 1 } }), /choose one kind of Gaming Set: pass backgroundToolChoice/);
    assert.throws(() => buildCharacterFromSRD({ ...baseOptions, backgroundToolChoice: "Dice Set" }), /not a choice/);
  });

  test("applies the background's ability score increase", () => {
    const built = buildCharacterFromSRD(baseOptions);
    assert.deepEqual(built.abilityScores, {
      str: 10,
      dex: 14,
      con: 13,
      int: 12,
      wis: 13,
      cha: 8,
    });
  });

  test("accepts a three-way +1/+1/+1 split", () => {
    const built = buildCharacterFromSRD({
      ...baseOptions,
      abilityScoreIncrease: { int: 1, wis: 1, cha: 1 },
    });
    assert.deepEqual(built.abilityScores, {
      str: 10,
      dex: 14,
      con: 13,
      int: 11,
      wis: 13,
      cha: 9,
    });
  });

  test("computes max HP from the class hit die plus the final con modifier", () => {
    const built = buildCharacterFromSRD(baseOptions);
    // Fighter hit_dice "D10" -> 10, con 13 -> modifier +1
    assert.equal(built.maxHP, 11);
  });

  test("adds a Dwarf's Dwarven Toughness +1 to max HP at creation", () => {
    const built = buildCharacterFromSRD({ ...baseOptions, species: "Dwarf" });
    // Same as the Elf baseline (11) plus Dwarven Toughness's +1.
    assert.equal(built.maxHP, 12);
  });

  test("computes unarmored AC as 10 + dex modifier", () => {
    const built = buildCharacterFromSRD({ ...baseOptions, classEquipmentChoice: "C" }); // the gold-only kit: no armor
    // dex 14 -> modifier +2
    assert.equal(built.ac, 12);
  });

  test("computes unarmored AC using a class's Unarmored Defense abilities (e.g. Barbarian's dex + con)", () => {
    const built = buildCharacterFromSRD({
      ...baseOptions,
      class: "Barbarian",
      skillProficiencies: ["Athletics", "Perception"],
      classEquipmentChoice: "A",
    });
    // dex 14 -> modifier +2, con 13 -> modifier +1
    assert.equal(built.ac, 13);
  });

  test("an item that raises Con recomputes a Barbarian's Unarmored Defense, though it isn't armor", () => {
    const built = new Character(buildCharacterFromSRD({ ...baseOptions, class: "Barbarian", skillProficiencies: ["Athletics", "Perception"], classEquipmentChoice: "A" }));
    withArmorRefresh(built, "Amulet of Health", () => built.addItem({ name: "Amulet of Health", abilityScores: { con: 19 }, equipped: true }));
    assert.equal(built.ac, 16); // dex +2, con +4
    withArmorRefresh(built, "Amulet of Health", () => built.unequipItem("Amulet of Health"));
    assert.equal(built.ac, 13);
  });

  test("a Monk's Unarmored Defense doesn't apply with a Shield; a Barbarian's does", () => {
    const monk = buildCharacterFromSRD({
      ...baseOptions,
      class: "Monk",
      abilityScores: { ...baseOptions.abilityScores, dex: 16, wis: 15 }, // wis 16 after the +1
      skillProficiencies: ["Acrobatics", "Insight"],
      classEquipmentChoice: "A",
      shield: true,
    });
    // 10 + dex 3 + shield 2, not 10 + dex 3 + wis 3 + shield 2
    assert.equal(monk.ac, 15);
    const barbarian = buildCharacterFromSRD({
      ...baseOptions,
      class: "Barbarian",
      skillProficiencies: ["Athletics", "Perception"],
      classEquipmentChoice: "A",
      shield: true,
    });
    // 10 + dex 2 + con 1 + shield 2
    assert.equal(barbarian.ac, 15);
  });

  test("wears the class kit's armor when armor is omitted", () => {
    const built = buildCharacterFromSRD({ ...baseOptions, abilityScores: { ...baseOptions.abilityScores, str: 15 }, classEquipmentChoice: "A" });
    assert.equal(built.ac, 16); // Chain Mail, no Dex
    assert.ok(built.inventory?.some(i => i.name === "Chain Mail" && i.equipped && i.slot === "armor"));
  });

  test("computes AC with armor", () => {
    const built = buildCharacterFromSRD({ ...baseOptions, armor: "Leather Armor" });
    // Leather Armor: 11 + Dex modifier (unlimited) -> 11 + 2
    assert.equal(built.ac, 13);
  });

  test("computes AC with armor and a shield", () => {
    const built = buildCharacterFromSRD({
      ...baseOptions,
      armor: "Leather Armor",
      shield: true,
    });
    assert.equal(built.ac, 15);
  });

  test("caps the dex bonus for medium armor", () => {
    const highDexOptions: BuildCharacterOptions = {
      ...baseOptions,
      abilityScores: { ...baseOptions.abilityScores, dex: 20 }, // modifier +5
    };
    const built = buildCharacterFromSRD({ ...highDexOptions, armor: "Scale Mail" });
    // Scale Mail: 14 + Dex modifier (max 2) -> 14 + 2, not 14 + 5
    assert.equal(built.ac, 16);
  });

  test("resolves the background's granted feat to its canonical SRD name", () => {
    const built = buildCharacterFromSRD(baseOptions); // Acolyte -> "Magic Initiate (Cleric)"
    assert.equal(built.backgroundFeat, "Magic Initiate");
  });

  test("records species/class/background and derived speed/saving throws", () => {
    const built = buildCharacterFromSRD(baseOptions);
    assert.equal(built.race, "Elf");
    assert.equal(built.characterClass, "Fighter");
    assert.equal(built.background, "Acolyte");
    assert.equal(built.level, 1);
    assert.equal(built.speed, 30);
    assert.deepEqual(built.savingThrowProficiencies, ["dex", "str"]);
  });

  test("throws when an ability outside the background's eligible set is chosen", () => {
    assert.throws(
      () =>
        buildCharacterFromSRD({
          ...baseOptions,
          abilityScoreIncrease: { str: 2, wis: 1 },
        }),
      /not an eligible ability/,
    );
  });

  test("throws when a single ability increase exceeds +2", () => {
    assert.throws(
      () =>
        buildCharacterFromSRD({
          ...baseOptions,
          abilityScoreIncrease: { int: 3 },
        }),
      /must be \+1 or \+2/,
    );
  });

  test("throws when a background increase would raise a score above 20", () => {
    assert.throws(
      () =>
        buildCharacterFromSRD({
          ...baseOptions,
          abilityScores: { ...baseOptions.abilityScores, int: 20 },
        }),
      /"int" would exceed 20/,
    );
  });

  test("throws on a negative increase even when the total is +3", () => {
    assert.throws(
      () =>
        buildCharacterFromSRD({
          ...baseOptions,
          abilityScoreIncrease: { int: 2, wis: 2, cha: -1 },
        }),
      /must be \+1 or \+2/,
    );
  });

  test("throws when the increases don't total +3", () => {
    assert.throws(
      () =>
        buildCharacterFromSRD({
          ...baseOptions,
          abilityScoreIncrease: { int: 2 },
        }),
      /must total \+3/,
    );
  });

  describe("skill proficiencies", () => {
    test("resolves chosen skills plus the background's fixed skills and fixed proficiency rows", () => {
      const built = buildCharacterFromSRD(baseOptions);
      assert.deepEqual(built.proficiencies, [
        "Athletics",
        "Perception",
        "Insight",
        "Religion",
        "Weapon Proficiencies: Simple and Martial weapons",
        "Armor Training: Light, Medium, and Heavy armor and Shields",
        "Calligrapher's Supplies",
      ]);
    });

    test("dedupes a chosen skill that overlaps with the background's fixed skills", () => {
      const built = buildCharacterFromSRD({
        ...baseOptions,
        skillProficiencies: ["Insight", "Perception"],
      });
      const insightCount = built.proficiencies!.filter(p => p === "Insight").length;
      assert.equal(insightCount, 1);
    });

    test("includes caller-supplied tool proficiencies verbatim", () => {
      const built = buildCharacterFromSRD({
        ...baseOptions,
        toolProficiencies: ["Thieves' Tools"],
      });
      assert.ok(built.proficiencies!.includes("Thieves' Tools"));
    });

    test("throws when the chosen skill count doesn't match the class's requirement", () => {
      assert.throws(
        () => buildCharacterFromSRD({ ...baseOptions, skillProficiencies: ["Athletics"] }),
        /Expected exactly 2/,
      );
    });

    test("throws for a skill outside the class's eligible list", () => {
      assert.throws(
        () =>
          buildCharacterFromSRD({
            ...baseOptions,
            skillProficiencies: ["Athletics", "Stealth"], // Stealth isn't a Fighter option
          }),
        /not one of the eligible options/,
      );
    });

    test("throws for a duplicate skill choice", () => {
      assert.throws(
        () =>
          buildCharacterFromSRD({
            ...baseOptions,
            skillProficiencies: ["Athletics", "Athletics"],
          }),
        /Duplicate skill/,
      );
    });
  });

  describe("equipment choices", () => {
    test("resolves the class and background equipment letters into an itemized, equipped inventory, with coins as gold", () => {
      const built = buildCharacterFromSRD(baseOptions);
      assert.deepEqual(
        built.inventory,
        [
          { name: "Studded Leather Armor", equipped: true, slot: "armor" },
          ...[
          "Scimitar",
          "Shortsword",
          "Longbow",
          "20 Arrows",
          "Quiver",
          "Dungeoneer's Pack",
          "Calligrapher's Supplies",
          "Book (prayers)",
          "Holy Symbol",
          "Parchment (10 sheets)",
          "Robe",
          ].map(name => ({ name, equipped: false })),
        ],
      );
      assert.equal(built.gold, 19);
    });

    test("an all-gold equipment option becomes gold, not an inventory item", () => {
      const built = buildCharacterFromSRD({
        ...baseOptions,
        class: "Fighter",
        skillProficiencies: ["Acrobatics", "Perception"],
        classEquipmentChoice: "C",
        armor: undefined,
      });
      assert.equal(built.gold, 155 + 8);
      assert.ok(!built.inventory?.some(i => /GP$/.test(i.name)));
    });

    test("throws for an invalid class equipment letter", () => {
      assert.throws(
        () => buildCharacterFromSRD({ ...baseOptions, classEquipmentChoice: "Z" }),
        /not a valid equipment option/,
      );
    });

    test("throws for an invalid background equipment letter", () => {
      assert.throws(
        () => buildCharacterFromSRD({ ...baseOptions, backgroundEquipmentChoice: "Z" }),
        /not a valid equipment option/,
      );
    });
  });
});

const fighterAbilityScores: AbilityScores = { str: 16, dex: 12, con: 14, int: 8, wis: 10, cha: 8 };

function newFighterCharacter(level: number): Character {
  return new Character({
    name: "Test Level-Up Fighter",
    abilityScores: { ...fighterAbilityScores }, // fresh copy -- Character doesn't clone this itself
    maxHP: 20,
    ac: 15,
    characterClass: "Fighter",
    level,
  });
}

function newDwarfFighterCharacter(level: number): Character {
  return new Character({
    name: "Test Level-Up Dwarf Fighter",
    abilityScores: { ...fighterAbilityScores },
    maxHP: 20,
    ac: 15,
    characterClass: "Fighter",
    race: "Dwarf",
    level,
  });
}

function newCharacterOfClass(characterClass: string, level: number, subclass?: string): Character {
  return new Character({
    name: `Test Level-Up ${characterClass}`,
    abilityScores: { ...fighterAbilityScores },
    maxHP: 20,
    ac: 15,
    characterClass,
    subclass,
    level,
  });
}

describe("buildCharacterFromSRD resource seeding", () => {
  test("a level-1 Barbarian is built with Rage seeded", () => {
    const built = buildCharacterFromSRD({
      ...baseOptions,
      class: "Barbarian",
      skillProficiencies: ["Athletics", "Perception"],
      classEquipmentChoice: "A",
    });
    assert.deepEqual(built.resources, [{ name: "Rage", current: 2, max: 2, recharge: "both" }]);
  });

  test("resource seeding is case-insensitive to the caller's class-name casing, matching findClass2024", () => {
    const built = buildCharacterFromSRD({
      ...baseOptions,
      class: "barbarian",
      skillProficiencies: ["Athletics", "Perception"],
      classEquipmentChoice: "A",
    });
    assert.deepEqual(built.resources, [{ name: "Rage", current: 2, max: 2, recharge: "both" }]);
  });

  test("a level-1 Rogue is built with no resources (no recognized resource)", () => {
    const built = buildCharacterFromSRD({
      ...baseOptions,
      class: "Rogue",
      skillProficiencies: ["Acrobatics", "Athletics", "Perception", "Stealth"],
    });
    assert.deepEqual(built.resources, []);
  });

  test("a level-1 Cleric is built with no resources (not granted until level 2)", () => {
    const built = buildCharacterFromSRD({
      ...baseOptions,
      class: "Cleric",
      skillProficiencies: ["Insight", "Religion"],
    });
    assert.deepEqual(built.resources, []);
  });
});

describe("classFeatureProgressionsAtLevel", () => {
  test("resolves a Barbarian's Rage Damage at level 1", () => {
    const result = classFeatureProgressionsAtLevel("Barbarian", 1);
    assert.equal(result["Rage Damage"], "+2");
  });

  test("resolves a higher Rage Damage at a higher level, picking the max qualifying row regardless of source order", () => {
    const result = classFeatureProgressionsAtLevel("Barbarian", 10);
    assert.equal(result["Rage Damage"], "+3");
  });

  test("omits a class-table feature whose lowest row hasn't been reached yet", () => {
    // Monk's "Focus Points" table starts at level 2; "Martial Arts" starts at level 1.
    const atLevel1 = classFeatureProgressionsAtLevel("Monk", 1);
    assert.equal("Focus Points" in atLevel1, false);
    assert.ok("Martial Arts" in atLevel1);

    const atLevel2 = classFeatureProgressionsAtLevel("Monk", 2);
    assert.ok("Focus Points" in atLevel2);
  });
});

describe("seedClassResource", () => {
  test("Barbarian's Rage at level 1", () => {
    assert.deepEqual(seedClassResource("Barbarian", 1), {
      name: "Rage",
      max: 2,
      recharge: "both",
    });
  });

  test("Barbarian's Rage grows with level", () => {
    assert.equal(seedClassResource("Barbarian", 3)?.max, 3);
    assert.equal(seedClassResource("Barbarian", 12)?.max, 5);
  });

  test("Fighter's Second Wind at level 1 (two uses, not one)", () => {
    assert.deepEqual(seedClassResource("Fighter", 1), {
      name: "Second Wind",
      max: 2,
      recharge: "both",
    });
  });

  test("Cleric, Monk, and Sorcerer grant no resource yet at level 1", () => {
    assert.equal(seedClassResource("Cleric", 1), undefined);
    assert.equal(seedClassResource("Monk", 1), undefined);
    assert.equal(seedClassResource("Sorcerer", 1), undefined);
  });

  test("Cleric, Monk, and Sorcerer each grant their resource starting exactly at level 2", () => {
    assert.deepEqual(seedClassResource("Cleric", 2), {
      name: "Channel Divinity",
      max: 2,
      recharge: "both",
    });
    assert.deepEqual(seedClassResource("Sorcerer", 2), {
      name: "Sorcery Points",
      max: 2,
      recharge: "longRest",
    });
    assert.deepEqual(seedClassResource("Monk", 2), {
      name: "Focus Points",
      max: 2,
      recharge: "both",
    });
  });

  test("Paladin's Channel Divinity grants one level later than Cleric's (level 3, not 2)", () => {
    assert.equal(seedClassResource("Paladin", 1), undefined);
    assert.equal(seedClassResource("Paladin", 2), undefined);
    assert.deepEqual(seedClassResource("Paladin", 3), {
      name: "Channel Divinity",
      max: 2,
      recharge: "both",
    });
  });

  test("classes with no recognized resource return undefined", () => {
    assert.equal(seedClassResource("Rogue", 1), undefined);
    assert.equal(seedClassResource("Wizard", 1), undefined);
  });
});

describe("resolveLevelUp", () => {
  test("resolves the hit die from the character's stored class", () => {
    const c = newFighterCharacter(1);
    const result = resolveLevelUp(c, { roll: false });
    // Fighter hit_dice "D10" -> average floor(10/2)+1=6, con 14 -> modifier +2
    assert.equal(result.hpGained, 8);
    assert.equal(result.newLevel, 2);
  });

  test("adds a Dwarf's Dwarven Toughness +1-per-level bonus on top of the normal hit die gain", () => {
    const c = newDwarfFighterCharacter(1);
    const before = { maxHP: c.maxHP, hp: c.hp };
    const result = resolveLevelUp(c, { roll: false });
    // Same Fighter hit die average (8) as the non-Dwarf case, plus Dwarven Toughness's +1.
    assert.equal(result.hpGained, 9);
    assert.equal(c.maxHP, before.maxHP + 9);
    assert.equal(c.hp, before.hp + 9);
  });

  test("includes the base class's own features gained at the new level", () => {
    const c = newFighterCharacter(2);
    const result = resolveLevelUp(c, { roll: false });
    assert.equal(result.newLevel, 3);
    assert.ok(result.newLevelFeatures.includes("Fighter Subclass"));
  });

  test("includes auto-derived classFeatureProgressions at the new level", () => {
    const c = newFighterCharacter(1);
    const result = resolveLevelUp(c, { roll: false });
    assert.equal(result.newLevel, 2);
    assert.equal(result.classFeatureProgressions["Weapon Mastery"], "3");
  });

  test("accepts and stores a subclass at the class's subclass-grant level (3)", () => {
    const c = newFighterCharacter(2);
    const result = resolveLevelUp(c, { roll: false, subclass: "Champion" });
    assert.equal(c.subclass, "Champion");
    assert.ok(result.newLevelFeatures.includes("Improved Critical"));
    assert.ok(result.newLevelFeatures.includes("Remarkable Athlete"));
  });

  test("throws when a subclass is offered at the wrong level", () => {
    const c = newFighterCharacter(1);
    assert.throws(
      () => resolveLevelUp(c, { roll: false, subclass: "Champion" }),
      /grants its subclass at level 3, not 2/,
    );
  });

  test("throws when the subclass doesn't belong to the character's class", () => {
    const c = newFighterCharacter(2);
    assert.throws(
      () => resolveLevelUp(c, { roll: false, subclass: "College of Lore" }),
      /is a subclass of "Bard", not "Fighter"/,
    );
  });

  test("a near-miss subclass or feat name is refused, not swapped for the closest one", () => {
    assert.throws(() => resolveLevelUp(newFighterCharacter(2), { roll: false, subclass: "Champio" }), /closest is "Champion"/);
  });

  test("a sheet with no subclass past the grant level can take one, with every feature up to the new level", () => {
    const c = newFighterCharacter(9);
    const result = resolveLevelUp(c, { roll: false, subclass: "Champion" }); // -> level 10
    assert.equal(c.subclass, "Champion");
    assert.ok(result.newLevelFeatures.includes("Improved Critical")); // level 3
    assert.ok(result.newLevelFeatures.includes("Additional Fighting Style")); // level 7
  });

  test("a sheet that already has a subclass can't take another", () => {
    const c = newFighterCharacter(2);
    resolveLevelUp(c, { roll: false, subclass: "Champion" });
    assert.throws(() => resolveLevelUp(c, { roll: false, subclass: "Champion" }), /already has the subclass "Champion"/);
  });

  test("a previously chosen subclass's features keep appearing on later level-ups", () => {
    const c = newFighterCharacter(2);
    resolveLevelUp(c, { roll: false, subclass: "Champion" }); // -> level 3
    const result = resolveLevelUp(c, { roll: false }); // -> level 4, no subclass passed this time
    assert.equal(result.newLevel, 4);
    assert.equal(c.subclass, "Champion");
  });

  test("requires an explicit hitDieSize when the character has no characterClass", () => {
    const c = new Character({
      name: "Freeform Test",
      abilityScores: fighterAbilityScores,
      maxHP: 10,
      ac: 12,
    });
    assert.throws(() => resolveLevelUp(c, {}), /has no characterClass set/);

    const result = resolveLevelUp(c, { hitDieSize: 8, roll: false });
    assert.equal(result.newLevel, 2);
    assert.deepEqual(result.newLevelFeatures, []);
    assert.deepEqual(result.classFeatureProgressions, {});
  });

  test("rejects class-only options for a character with no characterClass, without leveling", () => {
    const c = new Character({ name: "Freeform Options Test", abilityScores: { ...fighterAbilityScores }, maxHP: 10, ac: 12, level: 1 });
    assert.throws(() => resolveLevelUp(c, { hitDieSize: 8, roll: false, featChoice: "Alert" }), /featChoice can't be applied/);
    assert.throws(() => resolveLevelUp(c, { hitDieSize: 8, abilityScoreIncrease: { str: 2 } }), /abilityScoreIncrease/);
    assert.equal(c.level, 1);
  });

  describe("featChoice / abilityScoreIncrease", () => {
    test("applies a one-ability +2 Ability Score Improvement and records the feat", () => {
      const c = newFighterCharacter(3); // -> level 4, a feat-granting level
      const result = resolveLevelUp(c, {
        roll: false,
        featChoice: "Ability Score Improvement",
        abilityScoreIncrease: { str: 2 },
      });
      assert.equal(result.newLevel, 4);
      assert.equal(c.abilityScores.str, 18); // 16 + 2
      assert.deepEqual(c.feats, ["Ability Score Improvement"]);
    });

    test("a Constitution increase raises max HP for every level, past ones included", () => {
      const c = newFighterCharacter(3); // con 14 (+2)
      const before = c.maxHP;
      const result = resolveLevelUp(c, { roll: false, featChoice: "Ability Score Improvement", abilityScoreIncrease: { con: 2 } });
      // Fighter average 6 + con 2 = 8, plus (+3 - +2) x 4 levels = 4.
      assert.equal(result.hpGained, 12);
      assert.equal(c.maxHP, before + 12);
    });

    test("applies a two-ability +1/+1 Ability Score Improvement split", () => {
      const c = newFighterCharacter(3);
      resolveLevelUp(c, {
        roll: false,
        featChoice: "Ability Score Improvement",
        abilityScoreIncrease: { str: 1, dex: 1 },
      });
      assert.equal(c.abilityScores.str, 17);
      assert.equal(c.abilityScores.dex, 13);
    });

    test("records a non-ASI feat without touching ability scores", () => {
      const c = newFighterCharacter(3);
      const before = { ...c.abilityScores };
      resolveLevelUp(c, { roll: false, featChoice: "Alert" });
      assert.deepEqual(c.abilityScores, before);
      assert.deepEqual(c.feats, ["Alert"]);
    });

    test("addFeat never dedupes -- Ability Score Improvement can be retaken", () => {
      const c = newFighterCharacter(7); // -> level 8, another feat-granting level
      resolveLevelUp(c, {
        roll: false,
        featChoice: "Ability Score Improvement",
        abilityScoreIncrease: { con: 2 },
      });
      const c2 = newFighterCharacter(11); // -> level 12
      resolveLevelUp(c2, {
        roll: false,
        featChoice: "Ability Score Improvement",
        abilityScoreIncrease: { con: 2 },
      });
      assert.deepEqual(c.feats, ["Ability Score Improvement"]);
      assert.deepEqual(c2.feats, ["Ability Score Improvement"]);
    });

    test("throws when featChoice is offered at a non-feat-granting level", () => {
      const c = newFighterCharacter(1); // -> level 2, not a feat-granting level
      assert.throws(
        () => resolveLevelUp(c, { roll: false, featChoice: "Alert" }),
        /doesn't grant a feat choice at level 2/,
      );
    });

    test("throws when Ability Score Improvement is chosen without an abilityScoreIncrease", () => {
      const c = newFighterCharacter(3);
      assert.throws(
        () => resolveLevelUp(c, { roll: false, featChoice: "Ability Score Improvement" }),
        /requires an abilityScoreIncrease/,
      );
    });

    test("throws when abilityScoreIncrease is passed alongside a non-ASI feat", () => {
      const c = newFighterCharacter(3);
      assert.throws(
        () =>
          resolveLevelUp(c, {
            roll: false,
            featChoice: "Alert",
            abilityScoreIncrease: { str: 2 },
          }),
        /only applies to the "Ability Score Improvement" feat/,
      );
    });

    test("throws for a malformed three-ability split", () => {
      const c = newFighterCharacter(3);
      assert.throws(
        () =>
          resolveLevelUp(c, {
            roll: false,
            featChoice: "Ability Score Improvement",
            abilityScoreIncrease: { str: 1, dex: 1, con: 1 },
          }),
        /one ability \+2, or two abilities \+1 each/,
      );
    });

    test("throws when a +2 increase would push an ability above 20", () => {
      const c = newFighterCharacter(3);
      c.abilityScores.str = 19;
      assert.throws(
        () =>
          resolveLevelUp(c, {
            roll: false,
            featChoice: "Ability Score Improvement",
            abilityScoreIncrease: { str: 2 },
          }),
        /would exceed 20/,
      );
    });

    describe("half-feats (a named feat's own built-in ability score increase)", () => {
      test("throws when a multi-ability half-feat is chosen without featAbilityChoice", () => {
        const c = newFighterCharacter(3); // Grappler -> Strength or Dexterity
        assert.throws(
          () => resolveLevelUp(c, { roll: false, featChoice: "Grappler" }),
          /grants \+1 to one of: str, dex -- pass featAbilityChoice/,
        );
      });

      test("applies a multi-ability half-feat's +1 to the chosen ability", () => {
        const c = newFighterCharacter(3);
        resolveLevelUp(c, { roll: false, featChoice: "Grappler", featAbilityChoice: "dex" });
        assert.equal(c.abilityScores.dex, 13); // 12 + 1
        assert.equal(c.abilityScores.str, 16); // unchanged
      });

      test("throws when featAbilityChoice isn't one of the half-feat's eligible abilities", () => {
        const c = newFighterCharacter(3);
        assert.throws(
          () => resolveLevelUp(c, { roll: false, featChoice: "Grappler", featAbilityChoice: "wis" }),
          /isn't one of "Grappler"'s eligible abilities: str, dex/,
        );
      });

      test("throws when featAbilityChoice is passed for a feat with no ability score increase", () => {
        const c = newFighterCharacter(3);
        assert.throws(
          () => resolveLevelUp(c, { roll: false, featChoice: "Alert", featAbilityChoice: "str" }),
          /has no built-in ability score increase/,
        );
      });

    });
  });

  describe("resource re-seeding", () => {
    test("a Barbarian's Rage max grows on level-up, and current gains the new use (like HP)", () => {
      const c = newCharacterOfClass("Barbarian", 2);
      c.addResource("Rage", 2, "both");
      c.useResource("Rage"); // current: 1, max: 2
      resolveLevelUp(c, { roll: false }); // -> level 3, Rage max 3
      assert.deepEqual(c.getResource("Rage"), { name: "Rage", current: 2, max: 3, recharge: "both" });
    });

    test("a Barbarian's Rage entry is unchanged across a level-up where the max doesn't grow", () => {
      const c = newCharacterOfClass("Barbarian", 8);
      c.addResource("Rage", 4, "both");
      resolveLevelUp(c, { roll: false }); // -> level 9, Rage max still 4 per the cached table
      assert.deepEqual(c.getResource("Rage"), { name: "Rage", current: 4, max: 4, recharge: "both" });
    });

    test("a Cleric gains Channel Divinity for the first time on reaching level 2", () => {
      const c = newCharacterOfClass("Cleric", 1);
      assert.deepEqual(c.resources, []);
      resolveLevelUp(c, { roll: false }); // -> level 2
      assert.deepEqual(c.getResource("Channel Divinity"), {
        name: "Channel Divinity",
        current: 2,
        max: 2,
        recharge: "both",
      });
    });

    test("a Paladin gains Channel Divinity only at level 3, not one level early", () => {
      const c = newCharacterOfClass("Paladin", 2);
      assert.deepEqual(c.resources, []);
      resolveLevelUp(c, { roll: false }); // -> level 3
      assert.deepEqual(c.getResource("Channel Divinity"), {
        name: "Channel Divinity",
        current: 2,
        max: 2,
        recharge: "both",
      });
    });

    test("a Rogue (no seeded resource) has no resources after level-up", () => {
      const c = newCharacterOfClass("Rogue", 1);
      resolveLevelUp(c, { roll: false });
      assert.deepEqual(c.resources, []);
    });

    test("a freeform character with no characterClass is unaffected by resource seeding", () => {
      const c = new Character({
        name: "Freeform Resource Test",
        abilityScores: fighterAbilityScores,
        maxHP: 10,
        ac: 12,
      });
      resolveLevelUp(c, { hitDieSize: 8, roll: false });
      assert.deepEqual(c.resources, []);
    });
  });
});

describe("audit fixes: SRD builder", () => {
  const rogue: BuildCharacterOptions = {
    name: "Test Halfling Rogue",
    species: "Halfling",
    class: "Rogue",
    background: "Criminal",
    abilityScores: { str: 9, dex: 16, con: 15, int: 14, wis: 15, cha: 16 },
    abilityScoreIncrease: { dex: 2, con: 1 },
    skillProficiencies: ["Perception", "Deception", "Insight", "Acrobatics"],
    classEquipmentChoice: "A",
    backgroundEquipmentChoice: "A",
    armor: "Leather Armor",
  };

  test("records species traits, lists Thieves' Tools once, and keeps expertise", () => {
    const built = buildCharacterFromSRD({ ...rogue, expertise: ["Stealth", "Sleight of Hand"] });
    const traitNames = built.traits?.map(t => t.name) ?? [];
    assert.ok(traitNames.includes("Luck") && traitNames.includes("Brave"));
    assert.ok(!traitNames.includes("Speed"));
    assert.equal(built.proficiencies?.filter(p => /thieves' tools/i.test(p)).length, 1);
    assert.deepEqual(built.expertise, ["Stealth", "Sleight of Hand"]);
  });

  test("refuses expertise in a skill without proficiency", () => {
    assert.throws(() => buildCharacterFromSRD({ ...rogue, expertise: ["Arcana"] }), /not proficient in: Arcana/);
  });

  test("only worn armor starts equipped, and taking it off drops AC to unarmored", () => {
    const character = new Character(buildCharacterFromSRD(rogue));
    assert.equal(character.inventory.filter(i => i.equipped).map(i => i.name).join(), "Leather Armor");
    assert.equal(character.ac, 15);
    character.unequipItem("Leather Armor");
    refreshArmorClass(character, "Leather Armor");
    assert.equal(character.ac, 14);
    character.ac = 99; // a non-armor item leaves a hand-set AC alone
    refreshArmorClass(character, "Shortsword");
    assert.equal(character.ac, 99);
  });

  test("selling the old suit leaves AC alone while non-SRD magic armor is worn", () => {
    const character = new Character(buildCharacterFromSRD(rogue));
    character.addItem({ name: "+1 Leather Armor", slot: "armor", acBonus: 1, equipped: true });
    character.removeItem("Leather Armor");
    refreshArmorClass(character, "Leather Armor");
    assert.equal(character.effectiveAC(), 16); // 15 base from the old suit's build, +1
  });

  test("a Dexterity increase at level-up raises AC in light armor", () => {
    const character = new Character({ ...buildCharacterFromSRD(rogue), level: 3 });
    assert.equal(character.ac, 15); // Leather 11 + Dex 18 (+4)
    resolveLevelUp(character, { roll: false, featChoice: "Ability Score Improvement", abilityScoreIncrease: { dex: 2 } });
    assert.equal(character.ac, 16); // Dex 20 (+5)
  });

  test("removing worn armor, or adding armor already worn, recomputes AC", () => {
    const character = new Character(buildCharacterFromSRD(rogue));
    character.removeItem("Leather Armor");
    refreshArmorClass(character, "Leather Armor");
    assert.equal(character.ac, 14);
    character.addItem({ name: "Studded Leather Armor", slot: "armor", equipped: true });
    refreshArmorClass(character, "Studded Leather Armor");
    assert.equal(character.ac, 16);
  });
});

describe("starting gear with split words in the SRD text", () => {
  test("a Druid wearing Leather Armor carries one suit, named correctly", () => {
    const druid = buildCharacterFromSRD({
      ...baseOptions,
      class: "Druid",
      skillProficiencies: ["Nature", "Insight"],
      classEquipmentChoice: "A",
      armor: "Leather Armor",
    });
    assert.deepEqual(druid.inventory?.filter(i => /ar\s*mor/i.test(i.name)), [
      { name: "Leather Armor", equipped: true, slot: "armor" },
    ]);
  });

  test("a Warlock's focus is an Arcane Focus", () => {
    const warlock = buildCharacterFromSRD({
      ...baseOptions,
      class: "Warlock",
      skillProficiencies: ["Arcana", "Deception"],
      classEquipmentChoice: "A",
    });
    assert.ok(warlock.inventory?.some(i => i.name === "Arcane Focus (orb)"));
  });
});

describe("resolveHitDieSize", () => {
  const scores = () => ({ str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 });
  test("a Wizard uses its class's d6, whatever size is passed", () => {
    const c = new Character({ name: "Hit Die Wizard", abilityScores: scores(), maxHP: 6, ac: 10, characterClass: "Wizard" });
    assert.equal(resolveHitDieSize(c), 6);
    assert.equal(resolveHitDieSize(c, 12), 6);
  });
  test("a classless character must pass a real hit die size", () => {
    const c = new Character({ name: "Hit Die Freeform", abilityScores: scores(), maxHP: 6, ac: 10 });
    assert.equal(resolveHitDieSize(c, 8), 8);
    assert.throws(() => resolveHitDieSize(c, 1000), /6, 8, 10 or 12/);
    assert.throws(() => resolveHitDieSize(c), /pass hitDieSize/);
  });
});

describe("catalog items and worn magic armor", () => {
  const fighter = () =>
    new Character({ name: "Catalog Fighter", abilityScores: { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 }, maxHP: 12, ac: 12, level: 1, characterClass: "Fighter" });
  const add = (c: Character, item: Parameters<Character["addItem"]>[0]) => withArmorRefresh(c, item.name, () => addItemFromCatalog(c, item));

  test("hand-typed bonuses stop at a +3 item's; catalog bonuses aren't checked", () => {
    const c = fighter();
    assert.throws(() => add(c, { name: "Sword of Cheating", slot: "weapon", attackBonus: 4 }), /attackBonus must be a whole number from -3 to \+3/);
    assert.throws(() => add(c, { name: "Big Amulet", slot: "accessory", acBonus: 4 }), /acBonus must be a whole number from 0/);
    assert.throws(() => add(c, { name: "Cursed Amulet", slot: "accessory", acBonus: -1 }), /from 0/);
    add(c, { name: "Odd Charm", slot: "accessory", savingThrowBonus: 3, abilityCheckBonus: -3 });
    add(c, { name: "Ring of Protection" });
    assert.equal(c.inventory.length, 2);
  });

  test("2024 magic armor brings its slot and +N; base AC comes from the armor, the +N stays a bonus", () => {
    const c = fighter();
    const result = add(c, { name: "Chain Mail (+1)", equipped: true });
    assert.deepEqual(result.fromCatalog, ["slot", "acBonus"]);
    assert.equal(c.ac, 16);
    assert.equal(c.effectiveAC(), 17);
    add(c, { name: "Shield (+1)", equipped: true });
    assert.deepEqual([c.ac, c.effectiveAC()], [18, 20]);
  });

  test("a value the caller passes wins over the catalog's", () => {
    const c = fighter();
    assert.deepEqual(add(c, { name: "Chain Mail (+1)", acBonus: 2 }).fromCatalog, ["slot"]);
    assert.equal(c.inventory[0].acBonus, 2);
  });

  test("an \"any armor\" item computes AC from its copy's baseArmor; without one, AC stays hand-set", () => {
    const c = fighter();
    add(c, { name: "Armor of Invulnerability", baseArmor: "Plate Armor", slot: "armor", equipped: true });
    assert.equal(c.ac, 18);
    withArmorRefresh(c, "Armor of Invulnerability", () => c.removeItem("Armor of Invulnerability"));
    assert.equal(c.ac, 12); // the removed copy's base was read before removal: back to unarmored 10 + Dex
    add(c, { name: "Armor of Invulnerability", slot: "armor", equipped: true });
    assert.equal(c.ac, 12);
  });
});

describe("rollBuildOptions", () => {
  test("every rolled build is legal, builds, and can do its job", () => {
    const classes = new Set<string>()
    for (let i = 0; i < 60; i++) {
      const options = rollBuildOptions(`Rolled ${i}`)
      const built = buildCharacterFromSRD(options)
      classes.add(built.characterClass!)
      if (options.class === "Rogue") assert.equal(options.expertise?.length, 2)
      assert.ok(Math.max(...Object.values(options.abilityScores)) >= 15)
      assert.ok(built.inventory!.length > 0, `${options.class} rolled the gold-only kit`)
    }
    assert.ok(classes.size >= 6, `only rolled ${[...classes].join(", ")}`)
  })
  test("avoids the party's classes and species while others remain", () => {
    const options = rollBuildOptions("Avoider", { classes: ["Barbarian", "Bard", "Cleric", "Druid", "Fighter", "Monk", "Paladin", "Ranger", "Rogue", "Sorcerer", "Warlock"], species: ["Human"] })
    assert.equal(options.class, "Wizard")
    assert.notEqual(options.species, "Human")
    assert.ok(rollBuildOptions("Fallback", { classes: listClasses2024() }).class)
  })
})

describe("arrangeForClass", () => {
  const rolls = [9, 15, 11, 17, 12, 13]
  test("the highest roll goes to the primary ability; the rest keep rolled order", () => {
    assert.deepEqual(arrangeForClass(rolls, ["int"]), { str: 9, dex: 15, con: 11, int: 17, wis: 12, cha: 13 })
    assert.deepEqual(arrangeForClass(rolls, ["str"]), { str: 17, dex: 9, con: 15, int: 11, wis: 12, cha: 13 })
  })
  test("two primaries take the top two", () => {
    const scores = arrangeForClass(rolls, ["dex", "wis"])
    assert.deepEqual([scores.dex, scores.wis], [17, 15])
    assert.deepEqual([scores.str, scores.con, scores.int, scores.cha], [9, 11, 12, 13])
  })
  test("Con below 10 trades with a score of 10 or more", () => {
    const scores = arrangeForClass([8, 14, 7, 16, 12, 9], ["int"], () => 0)
    assert.deepEqual(scores, { str: 8, dex: 7, con: 14, int: 16, wis: 12, cha: 9 })
  })
  test("pickPrimaryAbilities reads 'or' as one and 'and' as both", () => {
    assert.deepEqual(pickPrimaryAbilities("Strength or Dexterity", () => 0.99), ["dex"])
    assert.deepEqual(pickPrimaryAbilities("Dexterity and Wisdom").sort(), ["dex", "wis"])
  })
})

/** A rolled companion sheet of this class at level 1. */
function rolledCharacter(className: string): Character {
  for (;;) {
    const options = rollBuildOptions(`Rolled ${className}`, { classes: listClasses2024().filter(c => c !== className) })
    if (options.class === className) return new Character(buildCharacterFromSRD(options))
  }
}

describe("rollSpells", () => {
  test("a caster gets its table's cantrips and prepared spells; a fighter none", () => {
    const spells = rollSpells(rolledCharacter("Wizard"))
    assert.equal(spells.length, 7)
    assert.equal(new Set(spells).size, 7)
    assert.deepEqual(rollSpells(rolledCharacter("Fighter")), [])
    assert.equal(rollSpells(rolledCharacter("Paladin")).length, 2)
  })
  test("at a higher level it prepares more, from every spell level it has slots for", () => {
    const wizard = rolledCharacter("Wizard")
    rollLevelUps(wizard, 5)
    const spells = rollSpells(wizard)
    assert.equal(spells.length, 4 + 9)
  })
})

describe("rollLevelUps", () => {
  test("reaches the level with a subclass of its own class and an ASI at 4", () => {
    const fighter = rolledCharacter("Fighter")
    const before = Object.values(fighter.abilityScores).reduce((a, b) => a + b, 0)
    const results = rollLevelUps(fighter, 4)
    assert.equal(results.length, 3)
    assert.equal(fighter.level, 4)
    assert.ok(fighter.subclass)
    assert.equal(Object.values(fighter.abilityScores).reduce((a, b) => a + b, 0), before + 2)
    assert.ok(fighter.xp >= 2700)
  })
})

describe("rollWeaponMasteries", () => {
  test("as many as the class gets, carried weapons first; none for a non-martial class", () => {
    const fighter = rolledCharacter("Fighter")
    const picks = rollWeaponMasteries(fighter)
    assert.equal(picks.length, 3)
    assert.equal(new Set(picks).size, 3)
    assert.equal(rollWeaponMasteries(rolledCharacter("Rogue")).length, 2)
    assert.deepEqual(rollWeaponMasteries(rolledCharacter("Wizard")), [])
  })
})

describe("levelUpTo (create_character_from_srd's level)", () => {
  const feats = [{ level: 4, featChoice: "Ability Score Improvement", abilityScoreIncrease: { str: 2 } }];

  test("a level-5 Fighter is the same sheet as level 1 plus four level-ups with the same choices", () => {
    const direct = new Character(buildCharacterFromSRD(baseOptions));
    levelUpTo(direct, 5, { subclass: "Champion", feats });
    const stepwise = new Character(buildCharacterFromSRD(baseOptions));
    for (let level = 2; level <= 5; level++) {
      resolveLevelUp(stepwise, { roll: false, ...(level === 3 ? { subclass: "Champion" } : {}), ...(level === 4 ? { featChoice: "Ability Score Improvement", abilityScoreIncrease: { str: 2 } } : {}) });
    }
    assert.equal(direct.level, 5);
    assert.deepEqual(direct.toJSON(), stepwise.toJSON());
  });

  test("names every open choice instead of guessing, before changing the sheet", () => {
    const character = new Character(buildCharacterFromSRD(baseOptions));
    assert.throws(() => levelUpTo(character, 6), (e: Error) => /subclass \(level 3\): one of .*Champion/.test(e.message) && /level 4/.test(e.message) && /level 6/.test(e.message));
    assert.equal(character.level, 1);
    assert.throws(() => levelUpTo(character, 2, { subclass: "Champion" }), /takes one at level 3/);
    assert.throws(() => levelUpTo(character, 5, { subclass: "Champion", feats: [...feats, { level: 5, featChoice: "Alert" }] }), /level 5 grants no feat choice/);
  });
});
