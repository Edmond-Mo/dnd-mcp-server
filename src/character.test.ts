import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  Character,
  abilityModifier,
  proficiencyBonusForLevel,
  xpThresholdForLevel,
  addConditionToList,
  removeConditionFromList,
  tickConditionsList,
  characterSummary,
  type AbilityScores,
} from "./character.js";

const baseAbilityScores: AbilityScores = {
  str: 16,
  dex: 12,
  con: 14,
  int: 10,
  wis: 8,
  cha: 13,
};

describe("abilityModifier", () => {
  test("matches the standard 5e modifier table", () => {
    assert.equal(abilityModifier(1), -5);
    assert.equal(abilityModifier(8), -1);
    assert.equal(abilityModifier(9), -1);
    assert.equal(abilityModifier(10), 0);
    assert.equal(abilityModifier(11), 0);
    assert.equal(abilityModifier(12), 1);
    assert.equal(abilityModifier(15), 2);
    assert.equal(abilityModifier(16), 3);
    assert.equal(abilityModifier(20), 5);
  });
});

describe("proficiencyBonusForLevel", () => {
  test("matches the standard 5e table", () => {
    assert.equal(proficiencyBonusForLevel(1), 2);
    assert.equal(proficiencyBonusForLevel(4), 2);
    assert.equal(proficiencyBonusForLevel(5), 3);
    assert.equal(proficiencyBonusForLevel(8), 3);
    assert.equal(proficiencyBonusForLevel(9), 4);
    assert.equal(proficiencyBonusForLevel(12), 4);
    assert.equal(proficiencyBonusForLevel(13), 5);
    assert.equal(proficiencyBonusForLevel(16), 5);
    assert.equal(proficiencyBonusForLevel(17), 6);
    assert.equal(proficiencyBonusForLevel(20), 6);
  });
});

describe("xpThresholdForLevel", () => {
  test("matches the standard 5e XP table", () => {
    assert.equal(xpThresholdForLevel(1), 0);
    assert.equal(xpThresholdForLevel(2), 300);
    assert.equal(xpThresholdForLevel(5), 6500);
    assert.equal(xpThresholdForLevel(20), 355000);
  });

  test("throws outside the 1-20 range", () => {
    assert.throws(() => xpThresholdForLevel(21), /No XP threshold/);
    assert.throws(() => xpThresholdForLevel(0), /No XP threshold/);
  });
});

describe("condition input validation", () => {
  test("addConditionToList rejects a level or roundsRemaining below 1", () => {
    assert.throws(() => addConditionToList([], "Exhaustion", { level: -3 }), /level must be at least 1/);
    assert.throws(() => addConditionToList([], "Poisoned", { roundsRemaining: 0 }), /roundsRemaining must be at least 1/);
  });

  test("removeConditionFromList rejects levels below 1", () => {
    const exhausted = [{ name: "Exhaustion", level: 3 }];
    assert.throws(() => removeConditionFromList(exhausted, "Exhaustion", { levels: -4 }), /levels must be at least 1/);
  });
});

describe("Character", () => {
  test("takeDamage and heal reject negative amounts", () => {
    const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 3, ac: 15 });
    assert.throws(() => c.takeDamage(-5), /negative/);
    assert.throws(() => c.heal(-5), /negative/);
    assert.equal(c.hp, 3);
    assert.equal(c.tempHP, 0);
  });

  describe("constructor", () => {
    test("hp defaults to maxHP when not provided", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.hp, 10);
    });

    test("respects an explicit hp", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 4, ac: 15 });
      assert.equal(c.hp, 4);
    });

    test("proficiencyBonus defaults to 2, but respects an explicit value", () => {
      const withDefault = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(withDefault.proficiencyBonus, 2);

      const withExplicit = new Character({
        name: "T",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
        proficiencyBonus: 4,
      });
      assert.equal(withExplicit.proficiencyBonus, 4);
    });

    test("throws for an ability score below 1", () => {
      assert.throws(
        () =>
          new Character({
            name: "T",
            abilityScores: { ...baseAbilityScores, str: 0 },
            maxHP: 10,
            ac: 15,
          }),
        /Ability score str must be an integer between 1 and 30/,
      );
    });

    test("throws for an ability score above 30", () => {
      assert.throws(
        () =>
          new Character({
            name: "T",
            abilityScores: { ...baseAbilityScores, cha: 31 },
            maxHP: 10,
            ac: 15,
          }),
        /Ability score cha must be an integer between 1 and 30/,
      );
    });

    test("throws for a non-integer ability score", () => {
      assert.throws(
        () =>
          new Character({
            name: "T",
            abilityScores: { ...baseAbilityScores, dex: 12.5 },
            maxHP: 10,
            ac: 15,
          }),
        /Ability score dex must be an integer between 1 and 30/,
      );
    });

    test("allows the real 5e ability score range, including Epic Boon's max of 30", () => {
      const c = new Character({
        name: "T",
        abilityScores: { str: 1, dex: 30, con: 10, int: 10, wis: 10, cha: 10 },
        maxHP: 10,
        ac: 15,
      });
      assert.equal(c.abilityScores.str, 1);
      assert.equal(c.abilityScores.dex, 30);
    });

    test("throws for a non-positive maxHP", () => {
      assert.throws(
        () => new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 0, ac: 15 }),
        /maxHP must be positive, got 0/,
      );
    });

    test("throws for a non-positive ac", () => {
      assert.throws(
        () => new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 0 }),
        /ac must be a positive integer, got 0/,
      );
    });

    test("throws for a negative explicit hp", () => {
      assert.throws(
        () =>
          new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: -1, ac: 15 }),
        /hp can't be negative, got -1/,
      );
    });

    test("allows hp: 0 (unconscious, not invalid)", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 0, ac: 15 });
      assert.equal(c.hp, 0);
    });
  });

  describe("abilityModifier", () => {
    test("returns the modifier for the character's stored ability score", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.abilityModifier("str"), 3);
      assert.equal(c.abilityModifier("wis"), -1);
    });
  });

  describe("rollAbilityCheck", () => {
    test("uses just the ability modifier when not proficient", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      const result = c.rollAbilityCheck("str", 10);
      assert.equal(result.roll.modifier, 3);
    });

    test("adds the proficiency bonus when proficient", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      const result = c.rollAbilityCheck("str", 10, { proficient: true });
      assert.equal(result.roll.modifier, 3 + c.proficiencyBonus);
    });

    test("a saving throw without `proficient` uses the sheet's saving-throw proficiencies", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, savingThrowProficiencies: ["str", "con"] });
      assert.equal(c.rollAbilityCheck("str", 10, { isSavingThrow: true }).roll.modifier, 5);
      assert.equal(c.rollAbilityCheck("dex", 10, { isSavingThrow: true }).roll.modifier, c.abilityModifier("dex"));
      assert.equal(c.rollAbilityCheck("str", 10, { isSavingThrow: true, proficient: false }).roll.modifier, 3);
      assert.equal(c.rollAbilityCheck("str", 10).roll.modifier, 3);
    });

    describe("condition effects", () => {
      test("a Poisoned character's ability check rolls with disadvantage even if the caller passes advantage (condition/caller conflict cancels per dice.ts)", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Poisoned");
        const result = c.rollAbilityCheck("str", 10, { advantage: true });
        assert.equal(result.roll.mode, "normal");
      });

      test("a Poisoned character's saving throw is unaffected -- Poisoned doesn't touch saves", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Poisoned");
        const result = c.rollAbilityCheck("str", 10, { isSavingThrow: true });
        assert.equal(result.roll.mode, "normal");
      });

      test("a Restrained character's Dexterity save rolls with disadvantage; their Constitution save does not", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Restrained");
        const dexSave = c.rollAbilityCheck("dex", 10, { isSavingThrow: true });
        assert.equal(dexSave.roll.mode, "disadvantage");
        const conSave = c.rollAbilityCheck("con", 10, { isSavingThrow: true });
        assert.equal(conSave.roll.mode, "normal");
      });

      test("a Paralyzed character's Strength/Dexterity saves report success: false regardless of the rolled total", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Paralyzed");
        for (let i = 0; i < 50; i++) {
          assert.equal(c.rollAbilityCheck("str", 1, { isSavingThrow: true }).success, false);
          assert.equal(c.rollAbilityCheck("dex", 1, { isSavingThrow: true }).success, false);
        }
      });

      test("a Paralyzed character's Wisdom save is unaffected by the Str/Dex auto-fail", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Paralyzed");
        // dc -100 can't fail unless a wrongly-applied Str/Dex-style auto-fail kicks in.
        const results = Array.from(
          { length: 50 },
          () => c.rollAbilityCheck("wis", -100, { isSavingThrow: true }).success,
        );
        assert.ok(results.every(success => success));
      });

      test("calling rollAbilityCheck as an ability check on an incapacitated character throws", () => {
        for (const name of ["Paralyzed", "Stunned", "Unconscious", "Petrified", "Incapacitated"]) {
          const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
          c.addCondition(name);
          assert.throws(() => c.rollAbilityCheck("str", 10), /incapacitated/);
        }
      });

      test("calling rollAbilityCheck as a saving throw on the same character does not throw", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Paralyzed");
        assert.doesNotThrow(() => c.rollAbilityCheck("wis", 10, { isSavingThrow: true }));
      });

      test("requiresAction: false lets an incapacitated character make a non-action check without throwing", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Paralyzed");
        assert.doesNotThrow(() => c.rollAbilityCheck("wis", 10, { requiresAction: false }));
      });

      test("requiresAction defaults to true, so an incapacitated character still throws by default", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Stunned");
        assert.throws(() => c.rollAbilityCheck("wis", 10), /incapacitated/);
      });

      test("Exhaustion applies a cumulative -2-per-level modifier to the check total", () => {
        const exhausted = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        exhausted.addCondition("Exhaustion", { level: 3 });
        const fresh = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.equal(exhausted.rollAbilityCheck("str", 10).roll.modifier, fresh.rollAbilityCheck("str", 10).roll.modifier - 6);
      });

      test("a character with no active conditions behaves exactly as before", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        const result = c.rollAbilityCheck("str", 10);
        assert.equal(result.roll.mode, "normal");
        assert.equal(result.roll.modifier, 3);
      });

      test("a Blinded character auto-fails a requiresSight check regardless of the rolled total, including a natural 20", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Blinded");
        for (let i = 0; i < 50; i++) {
          assert.equal(c.rollAbilityCheck("wis", -100, { requiresSight: true }).success, false);
        }
      });

      test("a Blinded character's check without requiresSight is unaffected by the auto-fail", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Blinded");
        const result = c.rollAbilityCheck("wis", -100);
        assert.equal(result.success, true);
      });

      test("a Deafened character auto-fails a requiresHearing check; requiresHearing: false does not", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Deafened");
        assert.equal(c.rollAbilityCheck("wis", -100, { requiresHearing: true }).success, false);
        assert.equal(c.rollAbilityCheck("wis", -100, { requiresHearing: false }).success, true);
      });

      test("a Blinded character's requiresHearing check is unaffected -- the flags map to their own condition only", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Blinded");
        assert.equal(c.rollAbilityCheck("wis", -100, { requiresHearing: true }).success, true);
      });

      test("requiresSight/requiresHearing are ignored on a saving throw, even against a Blinded/Deafened character", () => {
        // dc -100 can't fail unless requiresSight/requiresHearing is wrongly applied to a save.
        const blinded = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        blinded.addCondition("Blinded");
        const blindedResults = Array.from(
          { length: 50 },
          () => blinded.rollAbilityCheck("wis", -100, { isSavingThrow: true, requiresSight: true }).success,
        );
        assert.ok(blindedResults.every(success => success));

        const deafened = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        deafened.addCondition("Deafened");
        const deafenedResults = Array.from(
          { length: 50 },
          () => deafened.rollAbilityCheck("wis", -100, { isSavingThrow: true, requiresHearing: true }).success,
        );
        assert.ok(deafenedResults.every(success => success));
      });

      test("a Blinded requiresSight auto-fail overrides even an advantage roll", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Blinded");
        for (let i = 0; i < 50; i++) {
          assert.equal(
            c.rollAbilityCheck("wis", -100, { requiresSight: true, advantage: true }).success,
            false,
          );
        }
      });
    });

    describe("no nat-20 / nat-1 override on saving throws (5e applies it to attacks and death saves only)", () => {
      test("a +16 saving throw vs DC 10 succeeds even on a natural 1", (t) => {
        t.mock.method(Math, "random", () => 0); // d20 shows 1
        const c = new Character({ name: "T", abilityScores: { ...baseAbilityScores, str: 30 }, proficiencyBonus: 6, maxHP: 10, ac: 15 });
        const result = c.rollAbilityCheck("str", 10, { isSavingThrow: true, proficient: true });
        assert.equal(result.roll.isCriticalMiss, true);
        assert.equal(result.roll.total, 17);
        assert.equal(result.success, true);
      });

      test("a natural 20 saving throw still fails against an unreachable DC", (t) => {
        t.mock.method(Math, "random", () => 0.99); // d20 shows 20
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        const result = c.rollAbilityCheck("str", 999, { isSavingThrow: true });
        assert.equal(result.roll.isCriticalHit, true);
        assert.equal(result.success, false);
      });

      test("a natural 20 does NOT auto-succeed a plain ability check", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        for (let i = 0; i < 500; i++) {
          const result = c.rollAbilityCheck("str", 999, { isSavingThrow: false });
          if (result.roll.isCriticalHit) {
            assert.equal(result.success, false);
            return;
          }
        }
        assert.fail("expected at least one natural 20 in 500 ability checks");
      });
    });
  });

  describe("attack", () => {
    test("hit/miss/damage invariants hold across many rolls", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      for (let i = 0; i < 300; i++) {
        const result = c.attack("str", "1d6", 15);
        if (result.roll.isCriticalHit) {
          assert.equal(result.hit, true);
        } else if (result.roll.isCriticalMiss) {
          assert.equal(result.hit, false);
        } else {
          assert.equal(result.hit, result.roll.total >= 15);
        }
        assert.equal(result.damage !== null, result.hit);
      }
    });

    test("crits double the damage dice, not the modifier", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      let sawCrit = false;
      for (let i = 0; i < 300 && !sawCrit; i++) {
        const result = c.attack("str", "2d6+3", 15);
        if (result.roll.isCriticalHit) {
          sawCrit = true;
          assert.ok(result.damage);
          assert.equal(result.damage!.rolls.length, 4);
        }
      }
      assert.ok(sawCrit, "expected at least one critical hit in 300 attacks");
    });

    test("immune zeroes damage on a hit, regardless of the roll", () => {
      // AC 1 -- any hit except the nat-1-always-misses override, so loop for a real hit.
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      let sawHit = false;
      for (let i = 0; i < 100 && !sawHit; i++) {
        const result = c.attack("str", "2d6+3", 1, { immune: true });
        if (!result.roll.isCriticalMiss) {
          sawHit = true;
          assert.equal(result.hit, true);
          assert.ok(result.damage);
          assert.equal(result.damage!.total, 0);
          assert.ok(result.damage!.rolls.length > 0); // dice still rolled, just zeroed
        }
      }
      assert.ok(sawHit, "expected at least one non-crit-miss (hit) in 100 attacks");
    });

    test("immune has no effect on a miss (damage stays null)", () => {
      // AC 999 -- unreachable except by the nat-20-always-hits override, so loop for a real miss.
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      let sawMiss = false;
      for (let i = 0; i < 100 && !sawMiss; i++) {
        const result = c.attack("str", "2d6+3", 999, { immune: true });
        if (!result.roll.isCriticalHit) {
          sawMiss = true;
          assert.equal(result.hit, false);
          assert.equal(result.damage, null);
        }
      }
      assert.ok(sawMiss, "expected at least one non-crit (miss) in 100 attacks");
    });

    describe("condition effects", () => {
      test("attacking a Paralyzed target with withinFiveFeet: true always upgrades a hit to a critical", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        let sawNonCritHitTotal = false;
        for (let i = 0; i < 200; i++) {
          const result = c.attack("str", "1d6", 1, {
            targetConditions: [{ name: "Paralyzed" }],
            withinFiveFeet: true,
          });
          if (result.hit && !result.roll.isCriticalHit) sawNonCritHitTotal = true;
          if (result.hit) {
            assert.ok(result.damage);
            assert.equal(result.damage!.critical, true);
          }
        }
        assert.ok(sawNonCritHitTotal, "expected at least one hit that wasn't a natural 20, to prove the upgrade isn't just natural crits");
      });

      test("attacking a Paralyzed target with withinFiveFeet: false grants advantage but no auto-crit", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        for (let i = 0; i < 100; i++) {
          const result = c.attack("str", "1d6", 1, {
            targetConditions: [{ name: "Paralyzed" }],
            withinFiveFeet: false,
          });
          if (result.hit && !result.roll.isCriticalHit) {
            assert.equal(result.damage!.critical, false);
          }
        }
      });

      test("omitting withinFiveFeet against a Paralyzed target defaults to no auto-crit", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        for (let i = 0; i < 100; i++) {
          const result = c.attack("str", "1d6", 1, { targetConditions: [{ name: "Paralyzed" }] });
          if (result.hit && !result.roll.isCriticalHit) {
            assert.equal(result.damage!.critical, false);
          }
        }
      });

      test("attacking a Petrified or Stunned target with withinFiveFeet: true gets advantage but no auto-crit", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        for (const name of ["Petrified", "Stunned"]) {
          for (let i = 0; i < 50; i++) {
            const result = c.attack("str", "1d6", 1, {
              targetConditions: [{ name }],
              withinFiveFeet: true,
            });
            if (result.hit && !result.roll.isCriticalHit) {
              assert.equal(result.damage!.critical, false, `${name} should not auto-crit`);
            }
          }
        }
      });

      test("attacking a Prone target within 5 feet grants advantage; beyond 5 feet gives disadvantage", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        const near = c.attack("str", "1d6", 15, { targetConditions: [{ name: "Prone" }], withinFiveFeet: true });
        assert.equal(near.roll.mode, "advantage");
        const far = c.attack("str", "1d6", 15, { targetConditions: [{ name: "Prone" }], withinFiveFeet: false });
        assert.equal(far.roll.mode, "disadvantage");
      });

      test("attacking an Invisible target gives the attacker disadvantage", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        const result = c.attack("str", "1d6", 15, { targetConditions: [{ name: "Invisible" }] });
        assert.equal(result.roll.mode, "disadvantage");
      });

      test("an Invisible attacker's own attack rolls with advantage", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Invisible");
        const result = c.attack("str", "1d6", 15);
        assert.equal(result.roll.mode, "advantage");
      });

      test("a Poisoned attacker's own attack rolls with disadvantage", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Poisoned");
        const result = c.attack("str", "1d6", 15);
        assert.equal(result.roll.mode, "disadvantage");
      });

      test("an attacker with Exhaustion level 2 has a -4 modifier applied to their attack roll", () => {
        const exhausted = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        exhausted.addCondition("Exhaustion", { level: 2 });
        const fresh = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.equal(exhausted.attack("str", "1d6", 15).roll.modifier, fresh.attack("str", "1d6", 15).roll.modifier - 4);
      });

      test("an attack adds the proficiency bonus unless proficient: false is passed", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        const unproficient = c.attack("str", "1d6", 15, { proficient: false }).roll.modifier;
        assert.equal(c.attack("str", "1d6", 15).roll.modifier, unproficient + c.proficiencyBonus);
      });

      test("an incapacitated attacker throws when attack() is called", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition("Stunned");
        assert.throws(() => c.attack("str", "1d6", 15), /incapacitated/);
      });

      test("auto-crit has no effect on a miss", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        for (let i = 0; i < 100; i++) {
          const result = c.attack("str", "1d6", 999, {
            targetConditions: [{ name: "Paralyzed" }],
            withinFiveFeet: true,
          });
          if (!result.hit) {
            assert.equal(result.damage, null);
          }
        }
      });

      test("a character with no conditions and no targetConditions behaves exactly as before", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        const result = c.attack("str", "1d6", 15);
        assert.equal(result.roll.mode, "normal");
      });
    });
  });

  describe("takeDamage", () => {
    test("reduces hp and returns the new value", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.takeDamage(4), 6);
      assert.equal(c.hp, 6);
    });

    test("clamps at 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.takeDamage(100), 0);
      assert.equal(c.hp, 0);
    });

    test("adds Unconscious once hp reaches exactly 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      assert.equal(c.hasCondition("Unconscious"), true);
    });

    test("adds Unconscious when damage overkills past 0 (clamped)", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(100);
      assert.equal(c.hasCondition("Unconscious"), true);
    });

    test("does not add Unconscious while hp stays above 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(4);
      assert.equal(c.hasCondition("Unconscious"), false);
    });

    test("does not re-add Unconscious once the character is already dead", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 6 });
      assert.equal(c.isDead(), true);
      c.takeDamage(10);
      assert.equal(c.hasCondition("Unconscious"), false);
    });

    test("tempHP fully absorbs damage, leaving hp unchanged", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(10);
      c.takeDamage(6);
      assert.equal(c.tempHP, 4);
      assert.equal(c.hp, 10);
    });

    test("tempHP partially absorbs damage; the remainder reduces hp", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5);
      c.takeDamage(8);
      assert.equal(c.tempHP, 0);
      assert.equal(c.hp, 7);
    });

    test("behaves exactly as before when tempHP is 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(4);
      assert.equal(c.tempHP, 0);
      assert.equal(c.hp, 6);
    });

    test("takeDamage(0) with tempHP > 0 leaves both hp and tempHP unchanged", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5);
      c.takeDamage(0);
      assert.equal(c.tempHP, 5);
      assert.equal(c.hp, 10);
    });
  });

  describe("addTempHP", () => {
    test("sets tempHP on a fresh character (0 -> amount)", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.addTempHP(5), 5);
      assert.equal(c.tempHP, 5);
    });

    test("does not stack additively -- a lower grant leaves the higher value", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5);
      c.addTempHP(3);
      assert.equal(c.tempHP, 5);
    });

    test("a higher grant raises tempHP", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5);
      c.addTempHP(10);
      assert.equal(c.tempHP, 10);
    });

    test("stores an optional source label", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(10, { source: "Shield of Faith" });
      assert.equal(c.tempHP, 10);
      assert.equal(c.tempHPSource, "Shield of Faith");
    });

    test("a plain grant with no options leaves source/expiry undefined", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5);
      assert.equal(c.tempHPSource, undefined);
      assert.equal(c.tempHPExpiry, undefined);
    });

    test("a losing (lower) grant's source never overwrites the existing one", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(10);
      c.addTempHP(3, { source: "Bardic thing" });
      assert.equal(c.tempHP, 10);
      assert.equal(c.tempHPSource, undefined);
    });

    test("a winning grant's expiry replaces the old value", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(10);
      c.addTempHP(15, { expiresIn: { rounds: 3 } });
      assert.equal(c.tempHP, 15);
      assert.deepEqual(c.tempHPExpiry, { type: "rounds", roundsRemaining: 3 });
    });

    test("round-trips tempHPSource/tempHPExpiry through toJSON/fromJSON", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(10, { source: "Aid", expiresIn: { rest: "longRest" } });
      const restored = Character.fromJSON(c.toJSON());
      assert.equal(restored.tempHP, 10);
      assert.equal(restored.tempHPSource, "Aid");
      assert.deepEqual(restored.tempHPExpiry, { type: "rest", recharge: "longRest" });
    });
  });

  describe("heal", () => {
    test("increases hp and returns the new value", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 3, ac: 15 });
      assert.equal(c.heal(4), 7);
      assert.equal(c.hp, 7);
    });

    test("clamps at maxHP", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 3, ac: 15 });
      assert.equal(c.heal(100), 10);
      assert.equal(c.hp, 10);
    });

    test("clears death save counters", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      c.deathSaveSuccesses = 1;
      c.deathSaveFailures = 2;
      c.heal(4);
      assert.equal(c.deathSaveSuccesses, 0);
      assert.equal(c.deathSaveFailures, 0);
    });

    test("removes Unconscious once hp rises above 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      assert.equal(c.hasCondition("Unconscious"), true);
      c.heal(4);
      assert.equal(c.hasCondition("Unconscious"), false);
    });

    test("does not change tempHP", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 3, ac: 15 });
      c.addTempHP(5);
      c.heal(4);
      assert.equal(c.tempHP, 5);
    });

    test("healing by 0 (still at 0 hp) leaves Unconscious present", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      c.heal(0);
      assert.equal(c.hasCondition("Unconscious"), true);
    });

    test("healing above 0 hp keeps Unconscious from Sleep", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 30, hp: 20, ac: 15 });
      c.addCondition("Unconscious");
      c.heal(0);
      c.heal(3);
      assert.equal(c.hasCondition("Unconscious"), true);
    });

    test("healing by 0 at 0 hp keeps death save failures", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, hp: 0, deathSaveFailures: 2 });
      c.heal(0);
      assert.equal(c.deathSaveFailures, 2);
    });

    test("a long rest at 0 hp is refused", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, hp: 0 });
      assert.throws(() => c.longRest(), /0 hp/);
      assert.equal(c.hp, 0);
    });
  });

  describe("isDead / isUnconscious", () => {
    test("both false while conscious", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.isUnconscious(), false);
      assert.equal(c.isDead(), false);
    });

    test("isUnconscious true, isDead false at 0 hp with fewer than 3 failures", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      c.deathSaveFailures = 2;
      assert.equal(c.isUnconscious(), true);
      assert.equal(c.isDead(), false);
    });

    test("isDead true and isUnconscious false once failures reach 3", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      c.deathSaveFailures = 3;
      assert.equal(c.isDead(), true);
      assert.equal(c.isUnconscious(), false);
    });

    test("isDead is true once Exhaustion reaches level 6, even at full hp", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 6 });
      assert.equal(c.isDead(), true);
    });

    test("isDead stays false at Exhaustion level 5", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 5 });
      assert.equal(c.isDead(), false);
    });

    test("isUnconscious is false once Exhaustion reaches level 6, even at 0 hp with fewer than 3 death-save failures", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      c.deathSaveFailures = 1;
      c.addCondition("Exhaustion", { level: 6 });
      assert.equal(c.isDead(), true);
      assert.equal(c.isUnconscious(), false);
    });
  });

  describe("effectiveSpeed", () => {
    test("returns undefined when speed was never set", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.effectiveSpeed(), undefined);
    });

    test("returns the flat speed when no relevant conditions are active", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, speed: 30 });
      assert.equal(c.effectiveSpeed(), 30);
    });

    test("Grappled reduces speed to 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, speed: 30 });
      c.addCondition("Grappled");
      assert.equal(c.effectiveSpeed(), 0);
    });

    test("Restrained reduces speed to 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, speed: 30 });
      c.addCondition("Restrained");
      assert.equal(c.effectiveSpeed(), 0);
    });

    test("Exhaustion reduces speed by 5 ft per level", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, speed: 30 });
      c.addCondition("Exhaustion", { level: 2 });
      assert.equal(c.effectiveSpeed(), 20);
    });

    test("Exhaustion's speed reduction floors at 0, not negative", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, speed: 10 });
      c.addCondition("Exhaustion", { level: 6 });
      assert.equal(c.effectiveSpeed(), 0);
    });

    test("Grappled + Exhaustion still floors at 0 (Grappled's speed-0 wins, doesn't go negative)", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, speed: 30 });
      c.addCondition("Grappled");
      c.addCondition("Exhaustion", { level: 3 });
      assert.equal(c.effectiveSpeed(), 0);
    });
  });

  describe("inventory / equipment", () => {
    test("inventory defaults to []", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.deepEqual(c.inventory, []);
    });

    test("addItem pushes an entry, defaulting equipped to false", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      const result = c.addItem({ name: "Torch" });
      assert.deepEqual(c.inventory, [{ name: "Torch", equipped: false }]);
      assert.deepEqual(result, { unequipped: [] });
    });

    test("addItem always pushes -- two items can share a name", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "Dagger" });
      c.addItem({ name: "Dagger" });
      assert.equal(c.inventory.length, 2);
    });

    test("addItem with equipped: true equips immediately", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "Ring of Protection", acBonus: 1, equipped: true });
      assert.equal(c.inventory[0].equipped, true);
    });

    test("addItem throws for slot: armor with an implausibly large acBonus (likely a full AC rating, not a bonus)", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.throws(
        () => c.addItem({ name: "Chain Mail", slot: "armor", acBonus: 16 }),
        /looks like a full AC rating, not a bonus/,
      );
    });

    test("addItem allows a plausible armor acBonus", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "+3 Chain Mail", slot: "armor", acBonus: 3 });
      assert.equal(c.inventory[0].acBonus, 3);
    });

    test("addItem's acBonus guard only applies to slot: armor", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "Tome of Leadership and Influence", acBonus: 20 });
      assert.equal(c.inventory[0].acBonus, 20);
    });

    test("addItem preserves an optional ruleset, e.g. from a generate_loot roll", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "Bag of Holding", ruleset: "2024" });
      assert.equal(c.inventory[0].ruleset, "2024");
    });

    test("addItem leaves ruleset undefined when not given", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "Torch" });
      assert.equal(c.inventory[0].ruleset, undefined);
    });

    describe("equipItem / unequipItem / removeItem", () => {
      test("equipItem throws for an unknown item name", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.throws(() => c.equipItem("Nonexistent"), /not in T's inventory/);
      });

      test("unequipItem throws for an unknown item name", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.throws(() => c.unequipItem("Nonexistent"), /not in T's inventory/);
      });

      test("removeItem throws for an unknown item name", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.throws(() => c.removeItem("Nonexistent"), /not in T's inventory/);
      });

      test("equipItem on an already-equipped item is a no-op", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Boots", equipped: true });
        const result = c.equipItem("Boots");
        assert.deepEqual(result, { unequipped: [] });
      });

      test("unequipItem sets equipped to false", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Boots", equipped: true });
        c.unequipItem("Boots");
        assert.equal(c.inventory[0].equipped, false);
      });

      test("a counted item stacks by name, and removeItem takes a count off the stack", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Torch", quantity: 5 });
        c.addItem({ name: "torch", quantity: 3 });
        assert.equal(c.inventory.length, 1);
        assert.equal(c.inventory[0].quantity, 8);
        c.removeItem("Torch", 2);
        assert.equal(c.inventory[0].quantity, 6);
        c.removeItem("Torch", 6);
        assert.deepEqual(c.inventory, []);
      });

      test("removeItem deletes the entry entirely", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Torch" });
        c.removeItem("Torch");
        assert.deepEqual(c.inventory, []);
      });

      test("equipItem operates on the first match when duplicate names exist", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Dagger", damageBonus: 1 });
        c.addItem({ name: "Dagger", damageBonus: 2 });
        c.equipItem("Dagger");
        assert.equal(c.inventory[0].equipped, true);
        assert.equal(c.inventory[1].equipped, false);
      });
    });

    describe("slot caps", () => {
      test("equipping a second armor item auto-unequips the first (cap 1)", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Chain Mail", slot: "armor", equipped: true });
        const result = c.addItem({ name: "Plate Armor", slot: "armor", equipped: true });
        assert.deepEqual(result, { unequipped: ["Chain Mail"] });
        assert.equal(c.inventory.find(i => i.name === "Chain Mail")?.equipped, false);
        assert.equal(c.inventory.find(i => i.name === "Plate Armor")?.equipped, true);
      });

      test("equipping a second shield auto-unequips the first (cap 1)", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Shield", slot: "shield", equipped: true });
        c.addItem({ name: "Tower Shield", slot: "shield" });
        const result = c.equipItem("Tower Shield");
        assert.deepEqual(result, { unequipped: ["Shield"] });
      });

      test("weapons cap at 2 (two hands) -- a third auto-unequips the oldest-equipped", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Longsword", slot: "weapon", equipped: true });
        c.addItem({ name: "Dagger", slot: "weapon", equipped: true });
        const result = c.addItem({ name: "Handaxe", slot: "weapon", equipped: true });
        assert.deepEqual(result, { unequipped: ["Longsword"] });
        assert.equal(c.inventory.find(i => i.name === "Dagger")?.equipped, true);
        assert.equal(c.inventory.find(i => i.name === "Handaxe")?.equipped, true);
      });

      test("eviction follows true equip recency, not original insertion order", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "A", slot: "weapon", equipped: true });
        c.addItem({ name: "B", slot: "weapon", equipped: true });
        // Cap 2 is full (A, B). Equipping C evicts A, the genuinely oldest-equipped.
        let result = c.addItem({ name: "C", slot: "weapon", equipped: true });
        assert.deepEqual(result, { unequipped: ["A"] });
        // Re-equipping A should make it "newest" again, evicting B (oldest of B, C) next.
        result = c.equipItem("A");
        assert.deepEqual(result, { unequipped: ["B"] });
        // Re-equipping B should evict C -- NOT A, even though A sits earlier in the
        // underlying inventory array (A was added before C).
        result = c.equipItem("B");
        assert.deepEqual(result, { unequipped: ["C"] });
      });

      test("accessory slot is uncapped", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Ring 1", slot: "accessory", equipped: true });
        c.addItem({ name: "Ring 2", slot: "accessory", equipped: true });
        c.addItem({ name: "Ring 3", slot: "accessory", equipped: true });
        assert.ok(c.inventory.every(i => i.equipped));
      });

      test("an unslotted item never conflicts with anything", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Chain Mail", equipped: true }); // no slot -- e.g. starting gear
        const result = c.addItem({ name: "Plate Armor", slot: "armor", equipped: true });
        assert.deepEqual(result, { unequipped: [] });
        assert.equal(c.inventory.find(i => i.name === "Chain Mail")?.equipped, true);
      });
    });

    describe("effectiveAC / equipmentAttackBonus / equipmentDamageBonus / equipmentSavingThrowBonus", () => {
      test("effectiveAC equals ac when nothing is equipped", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.equal(c.effectiveAC(), 15);
      });

      test("effectiveAC adds an equipped item's acBonus", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Ring of Protection", acBonus: 1, equipped: true });
        assert.equal(c.effectiveAC(), 16);
      });

      test("an unequipped item's acBonus doesn't count", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Ring of Protection", acBonus: 1 });
        assert.equal(c.effectiveAC(), 15);
      });

      test("bonuses from multiple equipped items stack", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Ring of Protection", acBonus: 1, savingThrowBonus: 1, equipped: true });
        c.addItem({ name: "Cloak of Protection", acBonus: 1, savingThrowBonus: 1, equipped: true, slot: "accessory" });
        assert.equal(c.effectiveAC(), 17);
        assert.equal(c.equipmentSavingThrowBonus(), 2);
      });

      test("equipmentAttackBonus/equipmentDamageBonus default to 0 with nothing equipped", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.equal(c.equipmentAttackBonus(), 0);
        assert.equal(c.equipmentDamageBonus(), 0);
      });

      test("a trait's bonus stacks with an equipped item's bonus", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Ring of Protection", acBonus: 1, attackBonus: 1, equipped: true });
        c.addTrait({ name: "Fighting Style: Defense", source: "feat", acBonus: 1 });
        assert.equal(c.effectiveAC(), 17);
        assert.equal(c.equipmentAttackBonus(), 1);
      });
    });

    describe("traits (addTrait / removeTrait)", () => {
      test("traits defaults to []", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.deepEqual(c.traits, []);
      });

      test("addTrait pushes an entry, active immediately with no equip concept", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addTrait({ name: "Fire's Burn", source: "species", damageBonus: 2 });
        assert.deepEqual(c.traits, [{ name: "Fire's Burn", source: "species", damageBonus: 2 }]);
        assert.equal(c.equipmentDamageBonus(), 2);
      });

      test("addTrait refuses a bonus no 5e feature grants, and allows the limits", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.throws(() => c.addTrait({ name: "Godlike", source: "feat", attackBonus: 3 }), /attackBonus must be a whole number from -5 to \+2/);
        assert.throws(() => c.addTrait({ name: "Doom", source: "feat", savingThrowBonus: -6 }), /from -5/);
        c.addTrait({ name: "Archery", source: "class", attackBonus: 2 });
        c.addTrait({ name: "Curse", source: "feat", acBonus: -5 });
        assert.equal(c.traits.length, 2);
      });

      test("addTrait always pushes -- two traits can share a name", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addTrait({ name: "Ability Score Improvement" });
        c.addTrait({ name: "Ability Score Improvement" });
        assert.equal(c.traits.length, 2);
      });

      test("removeTrait removes the first match", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addTrait({ name: "Defense", acBonus: 1 });
        c.removeTrait("Defense");
        assert.deepEqual(c.traits, []);
      });

      test("removeTrait throws for an unknown trait name", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.throws(() => c.removeTrait("Nonexistent"), /not among T's traits/);
      });
    });

    describe("attack()/rollAbilityCheck() integration", () => {
      test("an equipped weapon's attackBonus/damageBonus stay out of other attacks; weaponAttackBonus/weaponDamageBonus carry it", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "+1 Longsword", slot: "weapon", attackBonus: 1, damageBonus: 1, equipped: true });
        const withoutBonus = new Character({ name: "T2", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        const base = withoutBonus.attack("str", "1d8", 1).roll.modifier; // AC 1 -- any hit except the nat-1-always-misses override

        assert.equal(c.attack("str", "1d4", 1).roll.modifier, base); // a dagger, a spell attack: no +1
        assert.equal(c.attack("str", "1d8", 1, { weaponAttackBonus: 1 }).roll.modifier, base + 1);
      });

      test("a non-weapon item's attackBonus still applies to every attack", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addItem({ name: "Ring of Aim", slot: "accessory", attackBonus: 1, equipped: true });
        const without = new Character({ name: "T2", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        assert.equal(c.attack("str", "1d4", 1).roll.modifier, without.attack("str", "1d4", 1).roll.modifier + 1);
      });

      test("weaponDamageBonus isn't doubled on a critical hit", () => {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        for (let i = 0; i < 300; i++) {
          const result = c.attack("str", "1d8", 999, { weaponDamageBonus: 1 }); // unreachable except via the nat-20-always-hits override
          if (result.roll.isCriticalHit && result.damage) {
            assert.equal(result.damage.flatBonus, 1);
            return;
          }
        }
        assert.fail("expected at least one critical hit in 300 attacks");
      });

      test("an equipped item's savingThrowBonus applies to a saving throw", () => {
        const withRing = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        withRing.addItem({ name: "Ring of Protection", savingThrowBonus: 1, equipped: true });
        const without = new Character({ name: "T2", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });

        const withResult = withRing.rollAbilityCheck("str", 10, { isSavingThrow: true });
        const withoutResult = without.rollAbilityCheck("str", 10, { isSavingThrow: true });

        assert.equal(withResult.roll.modifier, withoutResult.roll.modifier + 1);
      });

      test("an equipped item's savingThrowBonus does NOT apply to a plain ability check", () => {
        const withRing = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        withRing.addItem({ name: "Ring of Protection", savingThrowBonus: 1, equipped: true });
        const without = new Character({ name: "T2", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });

        const withResult = withRing.rollAbilityCheck("str", 10, { isSavingThrow: false });
        const withoutResult = without.rollAbilityCheck("str", 10, { isSavingThrow: false });

        assert.equal(withResult.roll.modifier, withoutResult.roll.modifier);
      });

      test("an equipped item's abilityCheckBonus applies to an ability check but not a saving throw", () => {
        const withStone = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        // Stone of Good Luck: +1 to ability checks AND saves.
        withStone.addItem({ name: "Stone of Good Luck", abilityCheckBonus: 1, savingThrowBonus: 1, equipped: true });
        const without = new Character({ name: "T2", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });

        const checkWith = withStone.rollAbilityCheck("str", 10, { isSavingThrow: false });
        const checkWithout = without.rollAbilityCheck("str", 10, { isSavingThrow: false });
        assert.equal(checkWith.roll.modifier, checkWithout.roll.modifier + 1);

        const saveWith = withStone.rollAbilityCheck("str", 10, { isSavingThrow: true });
        const saveWithout = without.rollAbilityCheck("str", 10, { isSavingThrow: true });
        // Only the savingThrowBonus feeds the save -- abilityCheckBonus must not double-count.
        assert.equal(saveWith.roll.modifier, saveWithout.roll.modifier + 1);
      });

      test("an unequipped item's abilityCheckBonus does not apply", () => {
        const withStone = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        withStone.addItem({ name: "Stone of Good Luck", abilityCheckBonus: 1, equipped: false });
        const without = new Character({ name: "T2", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });

        const withResult = withStone.rollAbilityCheck("str", 10, { isSavingThrow: false });
        const withoutResult = without.rollAbilityCheck("str", 10, { isSavingThrow: false });
        assert.equal(withResult.roll.modifier, withoutResult.roll.modifier);
      });

      test("a trait's abilityCheckBonus applies to an ability check", () => {
        const withTrait = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        withTrait.addTrait({ name: "Feat: Lucky-ish", source: "feat", abilityCheckBonus: 1 });
        const without = new Character({ name: "T2", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });

        const withResult = withTrait.rollAbilityCheck("dex", 10, { isSavingThrow: false });
        const withoutResult = without.rollAbilityCheck("dex", 10, { isSavingThrow: false });
        assert.equal(withResult.roll.modifier, withoutResult.roll.modifier + 1);
      });
    });
  });

  describe("rollDeathSave", () => {
    test("throws if the character is conscious", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.throws(() => c.rollDeathSave());
    });

    test("throws if the character is already dead", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      c.deathSaveFailures = 3;
      assert.throws(() => c.rollDeathSave());
    });

    test("produces one of the four valid 5e outcomes on every roll", () => {
      for (let i = 0; i < 500; i++) {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.takeDamage(10);
        const outcome = c.rollDeathSave();
        assert.equal(outcome.success, outcome.roll.total >= 10);

        if (c.hp > 0) {
          // nat 20: revives to 1 hp, both counters reset
          assert.equal(c.hp, 1);
          assert.equal(c.deathSaveSuccesses, 0);
          assert.equal(c.deathSaveFailures, 0);
          assert.equal(outcome.roll.isCriticalHit, true);
        } else {
          // starting from (0, 0), exactly one of: +1 success, +1 failure, or +2 failures (nat 1)
          const validOutcome =
            (c.deathSaveSuccesses === 1 && c.deathSaveFailures === 0) ||
            (c.deathSaveSuccesses === 0 && c.deathSaveFailures === 1) ||
            (c.deathSaveSuccesses === 0 && c.deathSaveFailures === 2);
          assert.ok(
            validOutcome,
            `unexpected outcome: successes=${c.deathSaveSuccesses} failures=${c.deathSaveFailures}`,
          );
        }
      }
    });

    test("Exhaustion's -2 per level applies to death saves", (t) => {
      t.mock.method(Math, "random", () => 0.5); // d20 shows 11
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 1 });
      c.takeDamage(10);
      const outcome = c.rollDeathSave();
      assert.equal(outcome.roll.total, 9);
      assert.equal(outcome.success, false);
    });

    test("deathSaveFailures never exceeds 3, even from a nat 1 at 2 failures", () => {
      for (let i = 0; i < 300; i++) {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.takeDamage(10);
        c.deathSaveFailures = 2;
        c.rollDeathSave();
        assert.ok(c.deathSaveFailures <= 3);
      }
    });

    test("deathSaveSuccesses never exceeds 3", () => {
      for (let i = 0; i < 300; i++) {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.takeDamage(10);
        c.deathSaveSuccesses = 2;
        c.rollDeathSave();
        assert.ok(c.deathSaveSuccesses <= 3);
      }
    });

    test("a Paralyzed/Stunned/Unconscious character can still roll a death save without throwing (not blocked by the ability-check incapacitation throw)", () => {
      for (const name of ["Paralyzed", "Stunned", "Unconscious"]) {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition(name);
        c.takeDamage(10);
        assert.doesNotThrow(() => c.rollDeathSave());
      }
    });

    test("a nat-20 revival removes Unconscious from conditions", () => {
      for (let i = 0; i < 500; i++) {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.takeDamage(10);
        c.rollDeathSave();
        if (c.hp > 0) {
          assert.equal(c.hasCondition("Unconscious"), false);
          return;
        }
      }
      assert.fail("expected at least one nat-20 revival in 500 rolls");
    });

    test("a character who reaches 3 death-save failures is isDead() and still shows Unconscious (no separate Dead condition)", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      c.deathSaveFailures = 3;
      assert.equal(c.isDead(), true);
      assert.equal(c.hasCondition("Unconscious"), true);
    });
  });

  describe("rollAbilityScores", () => {
    test("returns a 4d6-drop-lowest result for all six abilities", () => {
      const scores = Character.rollAbilityScores();
      const abilities = ["str", "dex", "con", "int", "wis", "cha"] as const;
      assert.equal(Object.keys(scores).length, 6);
      for (const ability of abilities) {
        const result = scores[ability];
        assert.equal(result.rolls.length, 4);
        assert.equal(result.kept.length, 3);
        assert.equal(result.dropped, Math.min(...result.rolls));
        assert.equal(result.total, result.kept.reduce((a, b) => a + b, 0));
      }
    });
  });

  describe("levelUp", () => {
    test("increases level, maxHP, and hp by the same rolled amount, and recomputes proficiencyBonus", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 4 });
      const before = { maxHP: c.maxHP, hp: c.hp };
      const result = c.levelUp(10); // con 14 -> modifier +2
      assert.equal(result.newLevel, 5);
      assert.equal(c.level, 5);
      assert.ok(result.hpGained >= 1 + 2 && result.hpGained <= 10 + 2);
      assert.equal(c.maxHP, before.maxHP + result.hpGained);
      assert.equal(c.hp, before.hp + result.hpGained);
      assert.equal(c.proficiencyBonus, 3);
      assert.equal(result.newProficiencyBonus, 3);
      assert.equal(result.xpForNextLevel, xpThresholdForLevel(6));
    });

    test("backfills an undefined starting level to 1, then levels to 2", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      const result = c.levelUp(8, { roll: false });
      assert.equal(result.newLevel, 2);
      assert.equal(c.level, 2);
    });

    test("uses the fixed average, not a roll, when roll: false", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 1 });
      // d10 average per 5e's official alternative: floor(10/2)+1 = 6, plus con modifier +2
      const result = c.levelUp(10, { roll: false });
      assert.equal(result.hpGained, 8);
    });

    test("throws once already at the level 20 cap", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 20 });
      assert.throws(() => c.levelUp(10), /level cap/);
    });

    test("xpForNextLevel is null once the new level is 20", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 19 });
      const result = c.levelUp(10);
      assert.equal(result.newLevel, 20);
      assert.equal(result.xpForNextLevel, null);
    });

    test("increments hitDiceRemaining by 1 alongside the level increase", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 4 });
      assert.equal(c.hitDiceRemaining, 4);
      c.levelUp(10);
      assert.equal(c.hitDiceRemaining, 5);
    });
  });

  describe("spendHitDice", () => {
    test("hitDiceRemaining defaults to level (or 1 if level is unset)", () => {
      const withLevel = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 3 });
      assert.equal(withLevel.hitDiceRemaining, 3);
      const withoutLevel = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(withoutLevel.hitDiceRemaining, 1);
    });

    test("rolls 1 die + Con modifier, heals that amount, decrements hitDiceRemaining by 1", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 100, hp: 50, ac: 15, level: 3 });
      const before = c.hitDiceRemaining;
      const result = c.spendHitDice(1, 10); // con 14 -> modifier +2
      assert.equal(result.rolls.length, 1);
      assert.ok(result.rolls[0] >= 1 && result.rolls[0] <= 10);
      assert.equal(result.hpGained, result.rolls[0] + 2);
      assert.equal(c.hp, 50 + result.hpGained);
      assert.equal(c.hitDiceRemaining, before - 1);
    });

    test("rolls multiple independent dice, each + Con modifier, and sums for the total", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 100, hp: 50, ac: 15, level: 3 });
      const result = c.spendHitDice(2, 8);
      assert.equal(result.rolls.length, 2);
      const expected = result.rolls.reduce((sum, r) => sum + r + 2, 0);
      assert.equal(result.hpGained, expected);
      assert.equal(c.hitDiceRemaining, 1);
    });

    test("throws when count exceeds hitDiceRemaining", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 1 });
      assert.throws(() => c.spendHitDice(2, 10));
    });

    test("throws when count is 0 or negative", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 3 });
      assert.throws(() => c.spendHitDice(0, 10));
      assert.throws(() => c.spendHitDice(-1, 10));
      assert.equal(c.hitDiceRemaining, 3, "a rejected spend must not mutate hitDiceRemaining");
    });

    test("roll: false uses the fixed per-die average, still + Con modifier", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 100, hp: 50, ac: 15, level: 3 });
      // d10 average: floor(10/2)+1 = 6, plus con modifier +2
      const result = c.spendHitDice(1, 10, { roll: false });
      assert.equal(result.rolls[0], 6);
      assert.equal(result.hpGained, 8);
    });

    test("respects heal()'s maxHP clamp", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 9, ac: 15, level: 3 });
      c.spendHitDice(1, 10);
      assert.equal(c.hp, 10);
    });

    test("a very negative Con modifier never reduces hp -- each die floors at 0", () => {
      const lowCon: AbilityScores = { ...baseAbilityScores, con: 1 }; // modifier -5
      const c = new Character({ name: "T", abilityScores: lowCon, maxHP: 100, hp: 50, ac: 15, level: 3 });
      const result = c.spendHitDice(3, 4, { roll: false }); // d4 average 3, +(-5) floored at 0
      assert.equal(result.hpGained, 0);
      assert.equal(c.hp, 50);
    });
  });

  describe("addCondition / removeCondition", () => {
    test("conditions defaults to an empty array", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.deepEqual(c.conditions, []);
    });

    test("addCondition adds by name and dedupes", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Prone");
      c.addCondition("Prone");
      assert.deepEqual(c.conditions, [{ name: "Prone" }]);
      assert.equal(c.hasCondition("Prone"), true);
    });

    test("removeCondition removes by name and no-ops if not present", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Prone");
      c.removeCondition("Poisoned");
      assert.deepEqual(c.conditions, [{ name: "Prone" }]);
      c.removeCondition("Prone");
      assert.deepEqual(c.conditions, []);
    });

    test("addCondition stacks Exhaustion's level instead of duplicating", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 2 });
      assert.equal(c.exhaustionLevel(), 2);
      c.addCondition("Exhaustion", { level: 1 });
      assert.equal(c.exhaustionLevel(), 3);
      assert.equal(c.conditions.length, 1);
    });

    test("addCondition caps Exhaustion's level at 6", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 5 });
      c.addCondition("Exhaustion", { level: 4 });
      assert.equal(c.exhaustionLevel(), 6);
    });

    test("removeCondition reduces Exhaustion by levels, dropping it entirely below 1", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 3 });
      c.removeCondition("Exhaustion", { levels: 2 });
      assert.equal(c.exhaustionLevel(), 1);
      c.removeCondition("Exhaustion", { levels: 1 });
      assert.equal(c.exhaustionLevel(), 0);
      assert.equal(c.hasCondition("Exhaustion"), false);
    });

    test("addCondition with roundsRemaining sets duration; re-adding without one leaves it untouched", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Poisoned", { roundsRemaining: 3 });
      c.addCondition("Poisoned");
      assert.deepEqual(c.conditions, [{ name: "Poisoned", roundsRemaining: 3 }]);
    });

    test("isIncapacitated is true for the agency-removing conditions, false otherwise", () => {
      const incapacitated = ["Incapacitated", "Paralyzed", "Stunned", "Unconscious", "Petrified"];
      for (const name of incapacitated) {
        const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
        c.addCondition(name);
        assert.equal(c.isIncapacitated(), true, `expected ${name} to incapacitate`);
      }
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Poisoned");
      c.addCondition("Prone");
      assert.equal(c.isIncapacitated(), false);
    });
  });

  describe("tickConditions", () => {
    test("removes a condition whose roundsRemaining reaches 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Poisoned", { roundsRemaining: 1 });
      c.tickConditions();
      assert.equal(c.hasCondition("Poisoned"), false);
    });

    test("decrements roundsRemaining without removing when still positive", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Poisoned", { roundsRemaining: 3 });
      c.tickConditions();
      assert.deepEqual(c.conditions, [{ name: "Poisoned", roundsRemaining: 2 }]);
    });

    test("leaves an indefinite condition (no roundsRemaining) untouched across many ticks", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Prone");
      for (let i = 0; i < 10; i++) c.tickConditions();
      assert.equal(c.hasCondition("Prone"), true);
    });

    test("leaves Exhaustion's level untouched, even after many ticks", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 3 });
      for (let i = 0; i < 10; i++) c.tickConditions();
      assert.equal(c.exhaustionLevel(), 3);
    });

    test("multiple timed conditions tick and expire independently", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Poisoned", { roundsRemaining: 1 });
      c.addCondition("Restrained", { roundsRemaining: 2 });
      c.tickConditions();
      assert.equal(c.hasCondition("Poisoned"), false);
      assert.deepEqual(c.conditions, [{ name: "Restrained", roundsRemaining: 1 }]);
    });

    test("clears a tempHP grant with a 1-round expiry after one tick", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(10, { source: "Fading Ward", expiresIn: { rounds: 1 } });
      c.tickConditions();
      assert.equal(c.tempHP, 0);
      assert.equal(c.tempHPSource, undefined);
      assert.equal(c.tempHPExpiry, undefined);
    });

    test("a 3-round tempHP expiry survives two ticks at roundsRemaining 1, then clears on the third", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(10, { expiresIn: { rounds: 3 } });
      c.tickConditions();
      c.tickConditions();
      assert.equal(c.tempHP, 10);
      assert.deepEqual(c.tempHPExpiry, { type: "rounds", roundsRemaining: 1 });
      c.tickConditions();
      assert.equal(c.tempHP, 0);
    });

    test("a tempHP grant with no expiry survives any number of ticks", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(10);
      for (let i = 0; i < 10; i++) c.tickConditions();
      assert.equal(c.tempHP, 10);
    });

    test("tempHP expiry clearing does not touch hp", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 7, ac: 15 });
      c.addTempHP(5, { expiresIn: { rounds: 1 } });
      c.tickConditions();
      assert.equal(c.tempHP, 0);
      assert.equal(c.hp, 7);
    });
  });

  describe("addConditionToList / removeConditionFromList / tickConditionsList (pure)", () => {
    test("addConditionToList and removeConditionFromList operate on a plain array, independent of Character", () => {
      let conditions = addConditionToList([], "Prone");
      assert.deepEqual(conditions, [{ name: "Prone" }]);
      conditions = removeConditionFromList(conditions, "Prone");
      assert.deepEqual(conditions, []);
    });

    test("addConditionToList stacks Exhaustion's level instead of duplicating", () => {
      let conditions = addConditionToList([], "Exhaustion", { level: 2 });
      conditions = addConditionToList(conditions, "Exhaustion", { level: 1 });
      assert.deepEqual(conditions, [{ name: "Exhaustion", level: 3 }]);
    });

    test("tickConditionsList decrements roundsRemaining and drops conditions that reach 0", () => {
      const conditions = tickConditionsList([
        { name: "Poisoned", roundsRemaining: 1 },
        { name: "Restrained", roundsRemaining: 2 },
        { name: "Prone" },
      ]);
      assert.deepEqual(conditions, [{ name: "Restrained", roundsRemaining: 1 }, { name: "Prone" }]);
    });

    test("none of the three mutate their input array", () => {
      const original = [{ name: "Poisoned", roundsRemaining: 1 }];
      addConditionToList(original, "Prone");
      removeConditionFromList(original, "Poisoned");
      tickConditionsList(original);
      assert.deepEqual(original, [{ name: "Poisoned", roundsRemaining: 1 }]);
    });
  });

  describe("resources (addResource / useResource / getResource)", () => {
    test("addResource creates a pool at full", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Rage", 3, "longRest");
      assert.deepEqual(c.getResource("Rage"), { name: "Rage", current: 3, max: 3, recharge: "longRest" });
    });

    test("useResource decrements current and returns true", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Rage", 3, "longRest");
      assert.equal(c.useResource("Rage"), true);
      assert.equal(c.getResource("Rage")!.current, 2);
    });

    test("useResource with an explicit amount decrements by that amount", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Ki", 5, "shortRest");
      assert.equal(c.useResource("Ki", 2), true);
      assert.equal(c.getResource("Ki")!.current, 3);
    });

    test("useResource on a pool at 0 current returns false and leaves state unchanged", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Rage", 1, "longRest");
      c.useResource("Rage");
      assert.equal(c.useResource("Rage"), false);
      assert.equal(c.getResource("Rage")!.current, 0);
    });

    test("useResource for a nonexistent pool returns false", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.useResource("Rage"), false);
    });

    test("useResource with amount 0 or negative returns false and does not increase current", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Rage", 3, "longRest");
      assert.equal(c.useResource("Rage", 0), false);
      assert.equal(c.useResource("Rage", -1), false);
      assert.equal(c.getResource("Rage")!.current, 3);
    });

    test("addResource on an existing name updates max/recharge and clamps current down", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Rage", 3, "longRest");
      c.addResource("Rage", 2, "both");
      const rage = c.getResource("Rage")!;
      assert.equal(rage.max, 2);
      assert.equal(rage.recharge, "both");
      assert.equal(rage.current, 2);
    });

    test("getResource returns undefined for an absent pool", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.getResource("Rage"), undefined);
    });
  });

  describe("gold (addGold / spendGold)", () => {
    test("defaults to 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.gold, 0);
    });

    test("addGold increases the balance", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addGold(50);
      assert.equal(c.gold, 50);
    });

    test("addGold throws on a negative amount", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.throws(() => c.addGold(-1), /non-negative/);
    });

    test("addGold refuses a total that would overflow to Infinity, keeping the balance", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addGold(1e306);
      assert.throws(() => c.addGold(1e306), /overflow/);
      assert.equal(c.gold, 1e306);
    });

    test("spendGold decrements the balance and returns true when affordable", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, gold: 100 });
      assert.equal(c.spendGold(40), true);
      assert.equal(c.gold, 60);
    });

    test("spendGold returns false and leaves the balance unchanged when unaffordable", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, gold: 10 });
      assert.equal(c.spendGold(20), false);
      assert.equal(c.gold, 10);
    });

    test("spendGold(0) succeeds (a free item); a negative amount returns false and does not increase gold", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, gold: 10 });
      assert.equal(c.spendGold(0), true);
      assert.equal(c.spendGold(-5), false);
      assert.equal(c.gold, 10);
    });
  });

  describe("shortRest / longRest", () => {
    test("shortRest restores a shortRest-recharge resource, leaves a longRest-only one untouched", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Ki", 3, "shortRest");
      c.addResource("Rage", 2, "longRest");
      c.useResource("Ki", 2);
      c.useResource("Rage");
      c.shortRest();
      assert.equal(c.getResource("Ki")!.current, 3);
      assert.equal(c.getResource("Rage")!.current, 1);
    });

    test("shortRest restores a both-recharge resource", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Second Wind", 1, "both");
      c.useResource("Second Wind");
      c.shortRest();
      assert.equal(c.getResource("Second Wind")!.current, 1);
    });

    test("shortRest does not change hp, hitDiceRemaining, or tempHP", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 4, ac: 15, level: 3 });
      c.addTempHP(2);
      c.shortRest();
      assert.equal(c.hp, 4);
      assert.equal(c.hitDiceRemaining, 3);
      assert.equal(c.tempHP, 2);
    });

    test("longRest restores hp to maxHP from a partial-hp state", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, hp: 3, ac: 15 });
      c.longRest();
      assert.equal(c.hp, 10);
    });

    test("longRest restores all spent hit dice (2024 rule)", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 100, ac: 15, level: 7 });
      c.spendHitDice(4, 10, { roll: false }); // 7 - 4 = 3 remaining
      c.longRest();
      assert.equal(c.hitDiceRemaining, 7);
    });

    test("longRest at level 1 restores exactly 1 hit die, not 0", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 1 });
      c.spendHitDice(1, 10, { roll: false });
      assert.equal(c.hitDiceRemaining, 0);
      c.longRest();
      assert.equal(c.hitDiceRemaining, 1);
    });

    test("longRest restores longRest- and both-recharge resources, leaves shortRest-only untouched", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addResource("Rage", 2, "longRest");
      c.addResource("Second Wind", 1, "both");
      c.addResource("Ki", 3, "shortRest");
      c.useResource("Rage");
      c.useResource("Second Wind");
      c.useResource("Ki", 2);
      c.longRest();
      assert.equal(c.getResource("Rage")!.current, 2);
      assert.equal(c.getResource("Second Wind")!.current, 1);
      assert.equal(c.getResource("Ki")!.current, 1);
    });

    test("longRest reduces Exhaustion by exactly 1 level", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 3 });
      c.longRest();
      assert.equal(c.exhaustionLevel(), 2);
    });

    test("longRest at Exhaustion 1 removes it entirely", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 1 });
      c.longRest();
      assert.equal(c.hasCondition("Exhaustion"), false);
    });

    test("longRest with no Exhaustion active is a no-op for that condition", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.doesNotThrow(() => c.longRest());
      assert.equal(c.hasCondition("Exhaustion"), false);
    });

    test("shortRest clears a tempHP grant with a shortRest expiry", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5, { expiresIn: { rest: "shortRest" } });
      c.shortRest();
      assert.equal(c.tempHP, 0);
      assert.equal(c.tempHPExpiry, undefined);
    });

    test("longRest also clears a tempHP grant with a shortRest expiry (a long rest subsumes it)", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5, { expiresIn: { rest: "shortRest" } });
      c.longRest();
      assert.equal(c.tempHP, 0);
    });

    test("a longRest-expiry tempHP grant survives shortRest, then clears on longRest", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5, { expiresIn: { rest: "longRest" } });
      c.shortRest();
      assert.equal(c.tempHP, 5);
      c.longRest();
      assert.equal(c.tempHP, 0);
    });

    test("longRest clears tempHP granted with no expiry", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTempHP(5);
      c.longRest();
      assert.equal(c.tempHP, 0);
    });

    test("a character with tempHP already 0 and no expiry is unaffected by rest calls", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.doesNotThrow(() => c.shortRest());
      assert.doesNotThrow(() => c.longRest());
      assert.equal(c.tempHP, 0);
    });
  });

  describe("inspiration", () => {
    test("hasInspiration defaults to false", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.hasInspiration, false);
    });

    test("grantInspiration sets hasInspiration to true", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.grantInspiration();
      assert.equal(c.hasInspiration, true);
    });

    test("useInspiration when true clears it and returns true", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.grantInspiration();
      assert.equal(c.useInspiration(), true);
      assert.equal(c.hasInspiration, false);
    });

    test("useInspiration when false returns false and leaves state unchanged", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.useInspiration(), false);
      assert.equal(c.hasInspiration, false);
    });

    test("grantInspiration is idempotent -- no stacking/count", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.grantInspiration();
      c.grantInspiration();
      assert.equal(c.hasInspiration, true);
      assert.equal(c.useInspiration(), true);
      assert.equal(c.useInspiration(), false);
    });
  });

  describe("toJSON / fromJSON", () => {
    test("round-trips through JSON.stringify and JSON.parse", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(3);

      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));

      assert.ok(restored instanceof Character);
      assert.deepEqual(restored.toJSON(), c.toJSON());
      assert.equal(restored.hp, 7);
    });

    test("an inventory item's baseWeapon survives the round trip", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "Flame Tongue", slot: "weapon", baseWeapon: "Longsword" });
      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));
      assert.equal(restored.inventory[0].baseWeapon, "Longsword");
    });

    test("death save progress survives the round trip", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      c.deathSaveSuccesses = 1;
      c.deathSaveFailures = 2;

      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));

      assert.equal(restored.deathSaveSuccesses, 1);
      assert.equal(restored.deathSaveFailures, 2);
    });

    test("conditions and backgroundFeat survive the round trip", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Prone");
      c.backgroundFeat = "Magic Initiate";

      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));

      assert.deepEqual(restored.conditions, [{ name: "Prone" }]);
      assert.equal(restored.backgroundFeat, "Magic Initiate");
    });

    test("tempHP, hitDiceRemaining, resources, and hasInspiration survive the round trip", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 3 });
      c.addTempHP(5);
      c.spendHitDice(1, 10, { roll: false });
      c.addResource("Rage", 3, "longRest");
      c.grantInspiration();

      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));

      assert.equal(restored.tempHP, 5);
      assert.equal(restored.hitDiceRemaining, 2);
      assert.deepEqual(restored.resources, [{ name: "Rage", current: 3, max: 3, recharge: "longRest" }]);
      assert.equal(restored.hasInspiration, true);
    });

    test("Condition objects with level and roundsRemaining round-trip", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addCondition("Exhaustion", { level: 3 });
      c.addCondition("Poisoned", { roundsRemaining: 2 });

      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));

      assert.deepEqual(restored.conditions, [
        { name: "Exhaustion", level: 3 },
        { name: "Poisoned", roundsRemaining: 2 },
      ]);
    });

    test("inventory survives the round trip", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "Ring of Protection", slot: "accessory", acBonus: 1, savingThrowBonus: 1, equipped: true });

      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));

      assert.deepEqual(restored.inventory, [
        {
          name: "Ring of Protection",
          equipped: true,
          slot: "accessory",
          acBonus: 1,
          savingThrowBonus: 1,
          equippedAt: 1,
        },
      ]);
    });

    test("gold survives the round trip, and defaults to 0 for pre-existing data without it", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addGold(75);

      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));
      assert.equal(restored.gold, 75);

      const legacy = Character.fromJSON({
        name: "T",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
      } as Parameters<typeof Character.fromJSON>[0]);
      assert.equal(legacy.gold, 0);
    });

    test("traits survive the round trip, and defaults to [] for pre-existing data without it", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addTrait({ name: "Fighting Style: Defense", source: "feat", acBonus: 1 });

      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));
      assert.deepEqual(restored.traits, [{ name: "Fighting Style: Defense", source: "feat", acBonus: 1 }]);

      const legacy = Character.fromJSON({
        name: "T",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
      } as Parameters<typeof Character.fromJSON>[0]);
      assert.deepEqual(legacy.traits, []);
    });

    test("fromJSON accepts legacy equipment: string[] data and migrates it into an unequipped inventory", () => {
      const restored = Character.fromJSON({
        name: "T",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
        equipment: ["Chain Mail", "Greatsword"],
      } as unknown as Parameters<typeof Character.fromJSON>[0]);

      assert.deepEqual(restored.inventory, [
        { name: "Chain Mail", equipped: false },
        { name: "Greatsword", equipped: false },
      ]);
    });

    test("fromJSON accepts a legacy conditions: string[] array and normalizes each entry", () => {
      const restored = Character.fromJSON({
        name: "T",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
        conditions: ["Prone", "Poisoned"] as unknown as Character["conditions"],
      });

      assert.deepEqual(restored.conditions, [{ name: "Prone" }, { name: "Poisoned" }]);
    });

    test("fromJSON normalizes a legacy bare 'Exhaustion' string to level 1, not a level-less entry", () => {
      const restored = Character.fromJSON({
        name: "T",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
        conditions: ["Exhaustion"] as unknown as Character["conditions"],
      });

      assert.equal(restored.exhaustionLevel(), 1);
      restored.addCondition("Exhaustion", { level: 2 });
      assert.equal(restored.exhaustionLevel(), 3);
    });
  });

  describe("persona", () => {
    test("is undefined by default", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.persona, undefined);
    });

    test("round-trips through toJSON/fromJSON when set at construction", () => {
      const c = new Character({
        name: "Kael",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
        persona: { voice: "gruff, short sentences", quirks: "chews on a toothpick" },
      });
      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));
      assert.deepEqual(restored.persona, c.persona);
    });

    test("setPersona creates a persona when absent", () => {
      const c = new Character({ name: "Kael", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.setPersona({ voice: "gruff, short sentences", motivation: "wants to clear his brother's name" });
      assert.deepEqual(c.persona, {
        voice: "gruff, short sentences",
        motivation: "wants to clear his brother's name",
      });
    });

    test("setPersona merges defined fields without blanking untouched ones", () => {
      const c = new Character({
        name: "Kael",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
        persona: { voice: "gruff, short sentences", quirks: "chews on a toothpick" },
      });
      c.setPersona({ bondToPlayer: "owes them a life debt" });
      assert.deepEqual(c.persona, {
        voice: "gruff, short sentences",
        quirks: "chews on a toothpick",
        bondToPlayer: "owes them a life debt",
      });
    });
  });

  describe("isPlayerCharacter", () => {
    test("defaults to false", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      assert.equal(c.isPlayerCharacter, false);
    });

    test("can be set true at construction", () => {
      const c = new Character({
        name: "T",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
        isPlayerCharacter: true,
      });
      assert.equal(c.isPlayerCharacter, true);
    });

    test("round-trips through toJSON/fromJSON", () => {
      const c = new Character({
        name: "T",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        ac: 15,
        isPlayerCharacter: true,
      });
      const restored = Character.fromJSON(JSON.parse(JSON.stringify(c)));
      assert.equal(restored.isPlayerCharacter, true);
    });
  });

  describe("characterSummary", () => {
    test("summarizes name/level/hp/conditions/status", () => {
      const c = new Character({
        name: "Kael",
        abilityScores: baseAbilityScores,
        maxHP: 10,
        hp: 7,
        ac: 15,
        level: 3,
        isPlayerCharacter: true,
      });
      c.addCondition("Poisoned");
      assert.deepEqual(characterSummary(c), {
        name: "Kael",
        isPlayerCharacter: true,
        level: 3,
        hp: 7,
        maxHP: 10,
        ac: 15,
        conditions: [{ name: "Poisoned" }],
        isDead: false,
        isUnconscious: false,
      });
    });

    test("ac reflects effectiveAC(), including an equipped item's acBonus", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.addItem({ name: "Ring of Protection", acBonus: 1, equipped: true });
      assert.equal(characterSummary(c).ac, 16);
      assert.equal(characterSummary(c).ac, c.effectiveAC());
    });

    test("isDead/isUnconscious reflect a downed character", () => {
      const c = new Character({ name: "T", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
      c.takeDamage(10);
      assert.equal(characterSummary(c).isUnconscious, true);
      assert.equal(characterSummary(c).isDead, false);
    });
  });
});

describe("death sticks", () => {
  const scores = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
  function deadCharacter(): Character {
    const c = new Character({ name: "Dead", abilityScores: scores, maxHP: 10, ac: 10 });
    c.takeDamage(10);
    c.deathSaveFailures = 3;
    return c;
  }

  test("heal() throws for a dead character and leaves them dead", () => {
    const c = deadCharacter();
    assert.throws(() => c.heal(5), /dead/);
    assert.equal(c.isDead(), true);
    assert.equal(c.hp, 0);
  });

  test("longRest() doesn't revive a dead character", () => {
    const c = deadCharacter();
    assert.throws(() => c.longRest(), /dead/);
    assert.equal(c.isDead(), true);
  });
});

describe("gold rounding", () => {
  test("repeated fractional sales don't drift", () => {
    const c = new Character({ name: "G", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10 });
    c.addGold(0.1);
    c.addGold(0.2);
    assert.equal(c.gold, 0.3);
  });
});

describe("damage at 0 hp", () => {
  const scores = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
  const downed = () => {
    const c = new Character({ name: "Down", abilityScores: scores, maxHP: 10, ac: 10 });
    c.takeDamage(10);
    return c;
  };

  test("a hit on a downed character is one failed death save", () => {
    const c = downed();
    c.takeDamage(3);
    assert.equal(c.deathSaveFailures, 1);
    assert.equal(c.hp, 0);
  });

  test("a critical hit on a downed character is two failed death saves", () => {
    const c = downed();
    c.takeDamage(3, { critical: true });
    assert.equal(c.deathSaveFailures, 2);
  });

  test("damage at 0 hp equal to max hp kills outright", () => {
    const c = downed();
    c.takeDamage(10);
    assert.equal(c.isDead(), true);
  });

  test("massive damage: leftover damage after dropping to 0 >= max hp kills outright", () => {
    const c = new Character({ name: "Massive", abilityScores: scores, maxHP: 10, ac: 10 });
    c.takeDamage(20);
    assert.equal(c.isDead(), true);
  });

  test("dropping to 0 with less leftover than max hp is only unconscious", () => {
    const c = new Character({ name: "Survives", abilityScores: scores, maxHP: 10, ac: 10 });
    c.takeDamage(19);
    assert.equal(c.isUnconscious(), true);
    assert.equal(c.deathSaveFailures, 0);
  });

  test("temp hp absorbing the whole hit on a downed character adds no failure", () => {
    const c = downed();
    c.addTempHP(5);
    c.takeDamage(3);
    assert.equal(c.deathSaveFailures, 0);
  });
});

describe("levelUp on a downed character", () => {
  const scores = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };

  test("a dead character stays dead at 0 hp, with max hp still raised", () => {
    const c = new Character({ name: "DeadLv", abilityScores: scores, maxHP: 10, ac: 10 });
    c.takeDamage(10);
    c.deathSaveFailures = 3;
    c.levelUp(8);
    assert.equal(c.hp, 0);
    assert.ok(c.maxHP > 10);
    assert.equal(c.isDead(), true);
  });

  test("an unconscious character stays unconscious at 0 hp", () => {
    const c = new Character({ name: "DownLv", abilityScores: scores, maxHP: 10, ac: 10 });
    c.takeDamage(10);
    c.levelUp(8);
    assert.equal(c.hp, 0);
    assert.equal(c.isUnconscious(), true);
  });
});

describe("stable characters", () => {
  const scores = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };
  const stable = () => {
    const c = new Character({ name: "Stable", abilityScores: scores, maxHP: 10, ac: 10 });
    c.takeDamage(10);
    c.deathSaveSuccesses = 3;
    return c;
  };

  test("a stable character can't roll death saves (so can't die from them)", () => {
    const c = stable();
    assert.throws(() => c.rollDeathSave(), /stable/);
    assert.equal(c.isDead(), false);
  });

  test("damage to a stable character restarts death saves: successes reset, one failure added", () => {
    const c = stable();
    c.takeDamage(2);
    assert.equal(c.deathSaveSuccesses, 0);
    assert.equal(c.deathSaveFailures, 1);
    assert.doesNotThrow(() => c.rollDeathSave());
  });

  test("stabilize clears failures and makes a dying character stable; refuses one who isn't dying", () => {
    const c = new Character({ name: "Dying", abilityScores: scores, maxHP: 10, ac: 10 });
    assert.throws(() => c.stabilize(), /isn't dying/);
    c.takeDamage(10);
    c.deathSaveFailures = 2;
    c.stabilize();
    assert.equal(c.deathSaveFailures, 0);
    assert.throws(() => c.rollDeathSave(), /stable/);
  });

  test("damage to a dying (not stable) character keeps its successes", () => {
    const c = stable();
    c.deathSaveSuccesses = 2;
    c.takeDamage(1);
    assert.equal(c.deathSaveSuccesses, 2);
    assert.equal(c.deathSaveFailures, 1);
  });
});

describe("Champion crit range", () => {
  const champion = (level: number) =>
    new Character({ name: "C", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, characterClass: "Fighter", subclass: "Champion", level });

  test("critOn follows Improved and Superior Critical", () => {
    assert.equal(champion(2).critOn(), 20);
    assert.equal(champion(3).critOn(), 19);
    assert.equal(champion(15).critOn(), 18);
    assert.equal(new Character({ name: "N", abilityScores: baseAbilityScores, maxHP: 10, ac: 15, level: 5 }).critOn(), 20);
  });

  test("a level-3 Champion's attacks crit on a 19", () => {
    const c = champion(3);
    for (let i = 0; i < 300; i++) {
      // AC 100: only a critical hit can land, so every hit proves the crit threshold reached the roll.
      const result = c.attack("str", "1d8", 100);
      assert.equal(result.hit, result.roll.chosen >= 19);
    }
  });
});

describe("rollAbilityCheck expertise", () => {
  test("adds the proficiency bonus twice, and expertise alone implies proficiency", () => {
    const c = new Character({ name: "E", abilityScores: baseAbilityScores, maxHP: 10, ac: 15 });
    const base = c.rollAbilityCheck("dex", 10).roll.modifier;
    assert.equal(c.rollAbilityCheck("dex", 10, { proficient: true, expertise: true }).roll.modifier, base + 2 * c.proficiencyBonus);
    assert.equal(c.rollAbilityCheck("dex", 10, { expertise: true }).roll.modifier, base + 2 * c.proficiencyBonus);
  });
});

describe("effective ability scores, Con-driven max HP, resistances", () => {
  const hero = (overrides: Partial<ConstructorParameters<typeof Character>[0]> = {}) =>
    new Character({ name: "Eff", abilityScores: { ...baseAbilityScores }, maxHP: 30, ac: 12, level: 3, ...overrides });

  test("an equipped item or a trait sets a score, never lowers one; the base is what's saved", () => {
    const c = hero();
    c.addItem({ name: "Gauntlets of Ogre Power", abilityScores: { str: 19 } });
    assert.equal(c.abilityModifier("str"), 3); // unequipped: base 16
    c.equipItem("Gauntlets of Ogre Power");
    assert.equal(c.effectiveAbilityScores().str, 19);
    assert.equal(c.abilityModifier("str"), 4);
    c.addTrait({ name: "Weak Charm", abilityScores: { str: 12, int: 15 } });
    assert.equal(c.effectiveAbilityScores().str, 19);
    assert.equal(c.effectiveAbilityScores().int, 15);
    assert.equal(c.toJSON().abilityScores.str, 16);
  });

  test("max HP follows the effective Con modifier times level, on gain and loss", () => {
    const c = hero(); // Con 14 (+2), level 3
    c.addItem({ name: "Amulet of Health", abilityScores: { con: 19 }, equipped: true }); // +4: +6 max HP
    assert.deepEqual([c.maxHP, c.hp], [36, 36]);
    c.takeDamage(10);
    c.unequipItem("Amulet of Health");
    assert.deepEqual([c.maxHP, c.hp], [30, 26]); // a loss only clamps hp
    c.equipItem("Amulet of Health");
    assert.deepEqual([c.maxHP, c.hp], [36, 32]); // a gain raises hp too
    c.removeItem("Amulet of Health");
    assert.deepEqual([c.maxHP, c.hp], [30, 30]);
    c.addTrait({ name: "Boon", abilityScores: { con: 18 } });
    assert.equal(c.maxHP, 36);
    c.removeTrait("Boon");
    assert.equal(c.maxHP, 30);
  });

  test("a gain at 0 hp leaves hp at 0; slot eviction counts as a loss", () => {
    const c = hero({ hp: 0 });
    c.addItem({ name: "Belt Plate", slot: "armor", abilityScores: { con: 18 }, equipped: true });
    assert.deepEqual([c.maxHP, c.hp], [36, 0]);
    c.addItem({ name: "Chain Mail", slot: "armor", equipped: true }); // evicts the plate
    assert.equal(c.maxHP, 30);
  });

  test("max HP never drops below 1, so the sheet still loads", () => {
    const c = hero({ maxHP: 3, level: 1, inventory: [{ name: "Big Amulet", equipped: true, abilityScores: { con: 30 } }] });
    c.unequipItem("Big Amulet");
    assert.equal(c.maxHP, 1);
    assert.doesNotThrow(() => Character.fromJSON(c.toJSON()));
  });

  test("takeDamage halves (rounding down) a type an equipped item or trait resists", () => {
    const c = hero({ maxHP: 50 });
    c.addItem({ name: "Ring of Fire Resistance", resistances: ["Fire"] });
    assert.equal(c.takeDamage(11, { damageType: "fire" }), 39); // not equipped: full
    c.equipItem("Ring of Fire Resistance");
    assert.deepEqual(c.resistances(), ["fire"]);
    assert.equal(c.takeDamage(11, { damageType: " FIRE " }), 34);
    assert.equal(c.takeDamage(5, { damageType: "cold" }), 29);
    c.addTrait({ name: "Infernal Legacy", resistances: ["cold"] });
    assert.equal(c.resistanceSource("cold"), "Infernal Legacy");
    assert.equal(c.takeDamage(5, { damageType: "cold" }), 27);
    assert.equal(c.takeDamage(5), 22);
  });
});

describe("proficiency corrections", () => {
  test("adding is once per name, case-insensitive; removing drops its Expertise too", () => {
    const c = new Character({ name: "Prof Test", abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis: 12, cha: 10 }, maxHP: 10, ac: 12, proficiencies: ["Stealth"], expertise: ["Stealth"] });
    assert.equal(c.addProficiency("Survival"), true);
    assert.equal(c.addProficiency("survival"), false);
    c.removeProficiency("stealth");
    assert.deepEqual(c.proficiencies, ["Survival"]);
    assert.deepEqual(c.expertise, []);
    assert.throws(() => c.removeProficiency("Arcana"), /not among Prof Test's proficiencies/);
  });
});

describe("level-up bookkeeping", () => {
  test("a milestone level-up raises XP to the new level's threshold, never lowers it", () => {
    const c = new Character({ name: "Milestone", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 8, ac: 10 });
    c.levelUp(8);
    c.levelUp(8);
    assert.equal(c.xp, 900);
    c.xp = 2000;
    c.levelUp(8);
    assert.equal(c.xp, 2700);
  });
  test("a resource whose max grows gains the new uses; one that shrinks is capped", () => {
    const c = new Character({ name: "Font", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 8, ac: 10 });
    c.addResource("Sorcery Points", 2, "longRest");
    c.useResource("Sorcery Points");
    c.addResource("Sorcery Points", 3, "longRest");
    assert.equal(c.resources[0].current, 2);
    c.addResource("Sorcery Points", 1, "longRest");
    assert.equal(c.resources[0].current, 1);
  });
});

describe("2-axis dynamic alignment", () => {
  test("initializes from preset or custom coordinates, shifts dynamically across quadrant boundaries, caps history, and round-trips JSON", () => {
    const c = new Character({ name: "Compass Hero", abilityScores: { str: 10, dex: 12, con: 10, int: 12, wis: 14, cha: 10 }, maxHP: 10, ac: 12 });
    assert.equal(c.alignment, undefined);

    const init = c.setAlignment({ preset: "Lawful Good", reason: "Swore to protect the fen folk" });
    assert.equal(init.label, "Lawful Good");
    assert.equal(init.lawChaos, 55);
    assert.equal(init.goodEvil, 55);
    assert.equal(init.history.length, 1);

    // Shift Law down by 30 (55 -> 25): crosses from Lawful Good into Neutral Good
    const s1 = c.shiftAlignment({ lawDelta: -30, reason: "Bribed the watch to slip past curfew", at: "15 Uktar, 1492 DR" });
    assert.equal(s1.crossedBoundary, true);
    assert.equal(s1.before.label, "Lawful Good");
    assert.equal(s1.after.label, "Neutral Good");
    assert.equal(s1.after.lawChaos, 25);
    assert.equal(s1.after.goodEvil, 55);

    // Clamping at ±100 and capping history at 10
    for (let i = 0; i < 12; i++) {
      c.shiftAlignment({ lawDelta: -20, goodDelta: -20, reason: `Dark turn ${i}` });
    }
    assert.equal(c.alignment?.lawChaos, -100);
    assert.equal(c.alignment?.goodEvil, -100);
    assert.equal(c.alignment?.history?.length, 10);

    // Validation & JSON round-trip
    assert.throws(() => c.shiftAlignment({ reason: "No delta" }), /non-zero/);
    const reloaded = Character.fromJSON(JSON.parse(JSON.stringify(c.toJSON())));
    assert.deepEqual(reloaded.alignment, c.alignment);
  });
});
