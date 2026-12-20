import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  Encounter,
  encounterMultiplier,
  suggestEncounterDifficulty,
  type Combatant,
} from "./encounter.js";

function makeCombatant(overrides: Partial<Combatant> = {}): Combatant {
  return {
    name: "Combatant",
    ac: 10,
    hp: 10,
    maxHp: 10,
    initiative: 10,
    isPersistedCharacter: false,
    xp: 0,
    ...overrides,
  };
}

describe("Encounter", () => {
  describe("constructor", () => {
    test("rejects duplicate combatant names", () => {
      assert.throws(
        () => new Encounter([makeCombatant({ name: "Goblin" }), makeCombatant({ name: "Goblin" })]),
        /Duplicate combatant name "Goblin"/,
      );
    });

    test("applyDamage and heal reject negative amounts", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      assert.throws(() => e.applyDamage("A", -5), /negative/);
      assert.throws(() => e.heal("A", -5), /negative/);
    });

    test("sorts combatants by initiative, descending", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", initiative: 5 }),
        makeCombatant({ name: "B", initiative: 20 }),
        makeCombatant({ name: "C", initiative: 10 }),
      ]);
      assert.deepEqual(
        e.combatants.map((c) => c.name),
        ["B", "C", "A"],
      );
    });

    test("does not mutate the input array", () => {
      const input = [
        makeCombatant({ name: "A", initiative: 5 }),
        makeCombatant({ name: "B", initiative: 20 }),
      ];
      new Encounter(input);
      assert.deepEqual(
        input.map((c) => c.name),
        ["A", "B"],
      );
    });

    test("starts at round 1, turnIndex 0, version 0", () => {
      const e = new Encounter([makeCombatant()]);
      assert.equal(e.round, 1);
      assert.equal(e.turnIndex, 0);
      assert.equal(e.version, 0);
    });

    test("throws for an empty combatants array", () => {
      assert.throws(() => new Encounter([]), /at least one combatant/);
    });

    test("throws for a non-positive maxHp", () => {
      assert.throws(
        () => new Encounter([makeCombatant({ name: "Goblin", maxHp: 0 })]),
        /"Goblin"'s maxHp must be positive, got 0/,
      );
    });

    test("throws for a negative hp", () => {
      assert.throws(
        () => new Encounter([makeCombatant({ name: "Goblin", hp: -1 })]),
        /"Goblin"'s hp can't be negative, got -1/,
      );
    });

    test("allows hp: 0 (already downed, not invalid)", () => {
      const e = new Encounter([makeCombatant({ hp: 0 })]);
      assert.equal(e.combatants[0].hp, 0);
    });

    test("throws for a non-positive ac", () => {
      assert.throws(
        () => new Encounter([makeCombatant({ name: "Goblin", ac: 0 })]),
        /"Goblin"'s ac must be positive, got 0/,
      );
    });

    test("conditions defaults to undefined -- an ad-hoc/monster combatant tracks none", () => {
      const e = new Encounter([makeCombatant()]);
      assert.equal(e.combatants[0].conditions, undefined);
    });

    test("accepts a combatant carrying conditions, e.g. snapshotted from a persisted character", () => {
      const e = new Encounter([makeCombatant({ conditions: [{ name: "Poisoned" }] })]);
      assert.deepEqual(e.combatants[0].conditions, [{ name: "Poisoned" }]);
    });
  });

  describe("initiative order", () => {
    test("combatants are sorted by initiative, descending", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", initiative: 5 }),
        makeCombatant({ name: "B", initiative: 20 }),
      ]);
      assert.deepEqual(
        e.combatants.map((c) => c.name),
        ["B", "A"],
      );
    });
  });

  describe("dead with hp left (Exhaustion 6)", () => {
    test("takes no turn and doesn't count as conscious for isCombatOver", () => {
      const e = new Encounter([
        makeCombatant({ name: "Hero", initiative: 20, isPersistedCharacter: true, isDead: true, hp: 7, team: "party" }),
        makeCombatant({ name: "Orc", initiative: 10, team: "enemies" }),
        makeCombatant({ name: "Orc 2", initiative: 5, team: "enemies" }),
      ]);
      assert.equal(e.getCurrentTurn().name, "Orc");
      e.nextTurn();
      e.nextTurn();
      assert.equal(e.getCurrentTurn().name, "Orc");
      assert.equal(e.isCombatOver(), true);
    });
  });

  describe("getCurrentTurn", () => {
    test("returns the combatant at the current turnIndex", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", initiative: 20 }),
        makeCombatant({ name: "B", initiative: 10 }),
      ]);
      assert.equal(e.getCurrentTurn().name, "A");
    });
  });

  describe("nextTurn", () => {
    test("advances through all combatants and wraps to a new round", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", initiative: 20 }),
        makeCombatant({ name: "B", initiative: 10 }),
        makeCombatant({ name: "C", initiative: 5 }),
      ]);

      const order: string[] = [e.getCurrentTurn().name];
      for (let i = 0; i < 4; i++) {
        order.push(e.nextTurn().name);
      }

      assert.deepEqual(order, ["A", "B", "C", "A", "B"]);
      assert.equal(e.round, 2);
    });

    test("skips a single downed combatant", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", initiative: 20 }),
        makeCombatant({ name: "B", initiative: 10, hp: 0 }),
        makeCombatant({ name: "C", initiative: 5 }),
      ]);
      assert.equal(e.nextTurn().name, "C"); // B is downed, skipped
    });

    test("skips multiple consecutive downed combatants", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", initiative: 20 }),
        makeCombatant({ name: "B", initiative: 15, hp: 0 }),
        makeCombatant({ name: "C", initiative: 10, hp: 0 }),
        makeCombatant({ name: "D", initiative: 5 }),
      ]);
      assert.equal(e.nextTurn().name, "D");
    });

    test("still increments round correctly while skipping through a wrap", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", initiative: 20 }),
        makeCombatant({ name: "B", initiative: 10, hp: 0 }),
      ]);
      // Starts on A; B is downed, so the only path forward wraps straight back to A, round 2.
      const next = e.nextTurn();
      assert.equal(next.name, "A");
      assert.equal(e.round, 2);
    });

    test("returns wherever the scan lands, without looping forever, when everyone is downed", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", initiative: 20, hp: 0 }),
        makeCombatant({ name: "B", initiative: 10, hp: 0 }),
      ]);
      const next = e.nextTurn();
      assert.ok(["A", "B"].includes(next.name));
    });
  });

  describe("upcomingTurns", () => {
    // Initiative values only set the order (constructor sorts desc); higher = earlier.
    function fiveInOrder(overrides: Record<string, Partial<Combatant>> = {}) {
      return new Encounter([
        makeCombatant({ name: "A", initiative: 50, ...overrides.A }),
        makeCombatant({ name: "B", initiative: 40, ...overrides.B }),
        makeCombatant({ name: "C", initiative: 30, ...overrides.C }),
        makeCombatant({ name: "D", initiative: 20, ...overrides.D }),
        makeCombatant({ name: "E", initiative: 10, ...overrides.E }),
      ]);
    }

    test("returns the next `count` turns in initiative order, same round, no new-round flag", () => {
      const e = fiveInOrder(); // current turn is A, round 1
      const queue = e.upcomingTurns();

      assert.deepEqual(
        queue.map(t => t.combatant.name),
        ["B", "C", "D"],
      );
      assert.ok(queue.every(t => t.round === 1));
      assert.ok(queue.every(t => t.startsNewRound === false));
    });

    test("a queued combatant shows a fresh turn, not what it spent last turn", () => {
      const e = fiveInOrder();
      e.setTurnState("B", { actionUsed: true, attacksLeft: 0 });
      assert.equal(e.upcomingTurns()[0].combatant.turnState, undefined);
      assert.equal(e.combatantNamed("B").turnState?.actionUsed, true, "the live record is untouched");
    });

    test("marks the round rollover when the current turn is last in initiative order", () => {
      const e = fiveInOrder();
      for (let i = 0; i < 4; i++) e.nextTurn(); // advance to E, still round 1

      const queue = e.upcomingTurns();
      assert.deepEqual(
        queue.map(t => t.combatant.name),
        ["A", "B", "C"],
      );
      assert.equal(queue[0].startsNewRound, true);
      assert.equal(queue[0].round, 2);
      assert.equal(queue[1].startsNewRound, false);
      assert.equal(queue[1].round, 2);
    });

    test("skips a mid-order downed combatant", () => {
      const e = fiveInOrder({ C: { hp: 0 } }); // current turn A
      assert.deepEqual(
        e.upcomingTurns().map(t => t.combatant.name),
        ["B", "D", "E"],
      );
    });

    test("increments the round once when the scan wraps past downed combatants at the end of the order", () => {
      const e = fiveInOrder({ D: { hp: 0 }, E: { hp: 0 } });
      for (let i = 0; i < 2; i++) e.nextTurn(); // advance to C, round 1

      const queue = e.upcomingTurns(2);
      assert.deepEqual(
        queue.map(t => t.combatant.name),
        ["A", "B"],
      );
      // The wrap past D and E rolls the round exactly once, not once per skipped combatant.
      assert.equal(queue[0].round, 2);
      assert.equal(queue[0].startsNewRound, true);
      assert.equal(queue[1].round, 2);
    });

    test("keeps repeats and stays `count` long when only two combatants are conscious", () => {
      const e = fiveInOrder({ C: { hp: 0 }, D: { hp: 0 }, E: { hp: 0 } }); // A and B conscious, current A
      const queue = e.upcomingTurns(3);

      assert.deepEqual(
        queue.map(t => t.combatant.name),
        ["B", "A", "B"],
      );
      assert.equal(queue.length, 3);
      assert.equal(queue[1].startsNewRound, true); // A acts again next round
      assert.equal(queue[1].round, 2);
    });

    test("guard boundary: two conscious fills the queue, one conscious returns []", () => {
      const twoConscious = fiveInOrder({ C: { hp: 0 }, D: { hp: 0 }, E: { hp: 0 } });
      assert.equal(twoConscious.upcomingTurns(3).length, 3);

      const oneConscious = fiveInOrder({ B: { hp: 0 }, C: { hp: 0 }, D: { hp: 0 }, E: { hp: 0 } });
      assert.deepEqual(oneConscious.upcomingTurns(3), []);
    });

    test("returns [] when every combatant is downed", () => {
      const e = fiveInOrder({
        A: { hp: 0 },
        B: { hp: 0 },
        C: { hp: 0 },
        D: { hp: 0 },
        E: { hp: 0 },
      });
      assert.deepEqual(e.upcomingTurns(), []);
    });

    test("honors the `count` argument at its edges", () => {
      const e = fiveInOrder();
      assert.equal(e.upcomingTurns(1).length, 1);
      assert.deepEqual(e.upcomingTurns(0), []);

      // With 2+ conscious, a count far larger than the roster still returns exactly `count`
      // entries (repeats), no error.
      const twoConscious = fiveInOrder({ C: { hp: 0 }, D: { hp: 0 }, E: { hp: 0 } });
      assert.equal(twoConscious.upcomingTurns(12).length, 12);
    });

    test("does not mutate encounter state", () => {
      const e = fiveInOrder();
      const turnIndexBefore = e.turnIndex;
      const roundBefore = e.round;
      const currentBefore = e.getCurrentTurn().name;

      e.upcomingTurns(5);

      assert.equal(e.turnIndex, turnIndexBefore);
      assert.equal(e.round, roundBefore);
      assert.equal(e.getCurrentTurn().name, currentBefore);
    });
  });

  describe("isCombatOver", () => {
    test("false while more than one team has a conscious combatant", () => {
      const e = new Encounter([
        makeCombatant({ name: "PC", team: "party" }),
        makeCombatant({ name: "Goblin", team: "enemies" }),
      ]);
      assert.equal(e.isCombatOver(), false);
    });

    test("true once one side is entirely downed", () => {
      const e = new Encounter([
        makeCombatant({ name: "PC", team: "party" }),
        makeCombatant({ name: "Goblin", team: "enemies" }),
      ]);
      e.applyDamage("Goblin", 100);
      assert.equal(e.isCombatOver(), true);
    });

    test("true when at most one combatant is left conscious", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", team: "enemies" }),
        makeCombatant({ name: "B", team: "enemies" }),
      ]);
      e.applyDamage("B", 100);
      assert.equal(e.isCombatOver(), true); // only A conscious, trivially one team
    });

    test("true for an encounter that never used teams and is down to the last combatant", () => {
      const e = new Encounter([
        makeCombatant({ name: "A" }),
        makeCombatant({ name: "B" }),
      ]);
      e.applyDamage("B", 100);
      assert.equal(e.isCombatOver(), true);
    });

    test("false at the start of an encounter with everyone conscious and no teams set", () => {
      const e = new Encounter([makeCombatant({ name: "A" }), makeCombatant({ name: "B" })]);
      // Teams aren't differentiated (both share the undefined default), so this falls back to
      // "at most one combatant conscious" rather than naively matching on team value -- otherwise
      // every teamless encounter would report combatOver from its very first turn.
      assert.equal(e.isCombatOver(), false);
    });
  });

  describe("applyDamage", () => {
    test("reduces hp and returns the updated combatant", () => {
      const e = new Encounter([makeCombatant({ name: "A", hp: 10 })]);
      const result = e.applyDamage("A", 4);
      assert.equal(result.hp, 6);
      assert.equal(e.combatants[0].hp, 6);
    });

    test("clamps at 0", () => {
      const e = new Encounter([makeCombatant({ name: "A", hp: 10 })]);
      const result = e.applyDamage("A", 100);
      assert.equal(result.hp, 0);
    });

    test("throws for an unknown combatant name", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      assert.throws(() => e.applyDamage("Ghost", 1));
    });
  });

  describe("setHp", () => {
    test("sets hp directly and returns the updated combatant", () => {
      const e = new Encounter([makeCombatant({ name: "A", hp: 10 })]);
      const result = e.setHp("A", 6);
      assert.equal(result.hp, 6);
      assert.equal(e.combatants[0].hp, 6);
    });

    test("clamps at 0", () => {
      const e = new Encounter([makeCombatant({ name: "A", hp: 10 })]);
      const result = e.setHp("A", -5);
      assert.equal(result.hp, 0);
    });

    test("throws for an unknown combatant name", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      assert.throws(() => e.setHp("Ghost", 1));
    });
  });

  describe("setConditions", () => {
    test("sets conditions directly and returns the updated combatant", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      const result = e.setConditions("A", [{ name: "Poisoned" }]);
      assert.deepEqual(result.conditions, [{ name: "Poisoned" }]);
      assert.deepEqual(e.combatants[0].conditions, [{ name: "Poisoned" }]);
    });

    test("overwrites the existing conditions list entirely, not merged", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", conditions: [{ name: "Prone" }] }),
      ]);
      const result = e.setConditions("A", [{ name: "Poisoned" }]);
      assert.deepEqual(result.conditions, [{ name: "Poisoned" }]);
    });

    test("an empty array clears the combatant's conditions", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", conditions: [{ name: "Prone" }] }),
      ]);
      const result = e.setConditions("A", []);
      assert.deepEqual(result.conditions, []);
    });

    test("throws for an unknown combatant name", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      assert.throws(() => e.setConditions("Ghost", []));
    });
  });

  describe("addCondition / removeCondition", () => {
    test("addCondition adds to an ad-hoc combatant's own conditions", () => {
      const e = new Encounter([makeCombatant({ name: "Goblin" })]);
      const result = e.addCondition("Goblin", "Prone");
      assert.deepEqual(result.conditions, [{ name: "Prone" }]);
      assert.deepEqual(e.combatants[0].conditions, [{ name: "Prone" }]);
    });

    test("addCondition stacks Exhaustion's level instead of duplicating", () => {
      const e = new Encounter([makeCombatant({ name: "Goblin" })]);
      e.addCondition("Goblin", "Exhaustion", { level: 2 });
      const result = e.addCondition("Goblin", "Exhaustion", { level: 1 });
      assert.deepEqual(result.conditions, [{ name: "Exhaustion", level: 3 }]);
    });

    test("removeCondition removes by name and no-ops if not present", () => {
      const e = new Encounter([makeCombatant({ name: "Goblin" })]);
      e.addCondition("Goblin", "Prone");
      e.removeCondition("Goblin", "Poisoned");
      assert.deepEqual(e.combatants[0].conditions, [{ name: "Prone" }]);
      const result = e.removeCondition("Goblin", "Prone");
      assert.deepEqual(result.conditions, []);
    });

    test("addCondition throws for a persisted character combatant", () => {
      const e = new Encounter([makeCombatant({ name: "Nott", isPersistedCharacter: true })]);
      assert.throws(() => e.addCondition("Nott", "Prone"), /persisted character/);
    });

    test("removeCondition throws for a persisted character combatant", () => {
      const e = new Encounter([makeCombatant({ name: "Nott", isPersistedCharacter: true })]);
      assert.throws(() => e.removeCondition("Nott", "Prone"), /persisted character/);
    });

    test("addCondition throws for an unknown combatant name", () => {
      const e = new Encounter([makeCombatant({ name: "Goblin" })]);
      assert.throws(() => e.addCondition("Ghost", "Prone"), /not found/);
    });

    test("removeCondition throws for an unknown combatant name", () => {
      const e = new Encounter([makeCombatant({ name: "Goblin" })]);
      assert.throws(() => e.removeCondition("Ghost", "Prone"), /not found/);
    });
  });

  describe("heal", () => {
    test("increases hp and returns the updated combatant", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", hp: 3, maxHp: 10 }),
      ]);
      const result = e.heal("A", 4);
      assert.equal(result.hp, 7);
      assert.equal(e.combatants[0].hp, 7);
    });

    test("clamps at maxHp", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", hp: 3, maxHp: 10 }),
      ]);
      const result = e.heal("A", 100);
      assert.equal(result.hp, 10);
    });

    test("throws for an unknown combatant name", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      assert.throws(() => e.heal("Ghost", 1));
    });
  });

  describe("totalXPEarned", () => {
    test("sums xp only for combatants at 0 hp or below", () => {
      const e = new Encounter([
        makeCombatant({ name: "PC", hp: 10, isPersistedCharacter: true, xp: 0 }),
        makeCombatant({ name: "Goblin1", hp: 0, xp: 50 }),
        makeCombatant({ name: "Goblin2", hp: 7, xp: 50 }),
      ]);
      assert.equal(e.totalXPEarned(), 50);

      e.applyDamage("Goblin2", 100);
      assert.equal(e.totalXPEarned(), 100);
    });

    test("is 0 when nothing has been defeated", () => {
      const e = new Encounter([makeCombatant({ hp: 10, xp: 50 })]);
      assert.equal(e.totalXPEarned(), 0);
    });
  });

  describe("monsterName / team fields", () => {
    test("are carried through on a combatant, defaulting to undefined", () => {
      const withoutThem = makeCombatant({ name: "A" });
      assert.equal(withoutThem.monsterName, undefined);
      assert.equal(withoutThem.team, undefined);

      const withThem = makeCombatant({ name: "B", monsterName: "Goblin", team: "enemies" });
      const e = new Encounter([withThem]);
      assert.equal(e.combatants[0].monsterName, "Goblin");
      assert.equal(e.combatants[0].team, "enemies");
    });
  });

  describe("setZone", () => {
    test("sets zone and returns the updated combatant", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      const result = e.setZone("A", "melee");
      assert.equal(result.zone, "melee");
      assert.equal(e.combatants[0].zone, "melee");
    });

    test("re-declaring overwrites the previous value", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      e.setZone("A", "far");
      const result = e.setZone("A", "near");
      assert.equal(result.zone, "near");
    });

    test("a freshly constructed Encounter's combatants all start with zone: undefined", () => {
      const e = new Encounter([makeCombatant({ name: "A" }), makeCombatant({ name: "B" })]);
      assert.equal(e.combatants[0].zone, undefined);
      assert.equal(e.combatants[1].zone, undefined);
    });

    test("nextTurn/applyDamage/heal/etc. leave an already-set zone untouched", () => {
      const e = new Encounter([
        makeCombatant({ name: "A", hp: 10 }),
        makeCombatant({ name: "B", hp: 10 }),
      ]);
      e.setZone("A", "melee");
      e.applyDamage("A", 3);
      e.heal("A", 1);
      e.nextTurn();
      assert.equal(e.combatants[0].zone, "melee");
    });

    test("throws for an unknown combatant name", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      assert.throws(() => e.setZone("Ghost", "melee"));
    });

    test("works for a persisted-character combatant, unlike addCondition/removeCondition", () => {
      const e = new Encounter([makeCombatant({ name: "Nott", isPersistedCharacter: true })]);
      const result = e.setZone("Nott", "near");
      assert.equal(result.zone, "near");
    });
  });

  describe("version", () => {
    test("nextTurn increments version by 1", () => {
      const e = new Encounter([makeCombatant({ name: "A" }), makeCombatant({ name: "B" })]);
      e.nextTurn();
      assert.equal(e.version, 1);
    });

    test("applyDamage increments version by 1", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      e.applyDamage("A", 1);
      assert.equal(e.version, 1);
    });

    test("heal increments version by 1", () => {
      const e = new Encounter([makeCombatant({ name: "A", hp: 3, maxHp: 10 })]);
      e.heal("A", 1);
      assert.equal(e.version, 1);
    });

    test("setHp increments version by 1", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      e.setHp("A", 5);
      assert.equal(e.version, 1);
    });

    test("setConditions increments version by 1", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      e.setConditions("A", [{ name: "Prone" }]);
      assert.equal(e.version, 1);
    });

    test("addCondition increments version by 1", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      e.addCondition("A", "Prone");
      assert.equal(e.version, 1);
    });

    test("removeCondition increments version by 1", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      e.addCondition("A", "Prone");
      e.removeCondition("A", "Prone");
      assert.equal(e.version, 2);
    });

    test("accumulates across multiple mutations of different kinds", () => {
      const e = new Encounter([makeCombatant({ name: "A" }), makeCombatant({ name: "B" })]);
      e.applyDamage("A", 1);
      e.heal("A", 1);
      e.nextTurn();
      assert.equal(e.version, 3);
    });

    test("read-only methods leave version unchanged", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      e.getCurrentTurn();
      e.isCombatOver();
      e.totalXPEarned();
      assert.equal(e.version, 0);
    });

    test("a throwing call does not increment version", () => {
      const e = new Encounter([makeCombatant({ name: "A" })]);
      assert.throws(() => e.setHp("Ghost", 1));
      assert.throws(() => e.applyDamage("Ghost", 1));
      assert.throws(() => e.heal("Ghost", 1));
      assert.throws(() => e.setConditions("Ghost", []));
      assert.throws(() => e.addCondition("Ghost", "Prone"));
      assert.throws(() => e.removeCondition("Ghost", "Prone"));
      assert.equal(e.version, 0);
    });
  });
});

describe("encounterMultiplier", () => {
  test("standard party (3-5) tiers", () => {
    assert.equal(encounterMultiplier(1, 4), 1);
    assert.equal(encounterMultiplier(2, 4), 1.5);
    assert.equal(encounterMultiplier(3, 4), 2);
    assert.equal(encounterMultiplier(6, 4), 2);
    assert.equal(encounterMultiplier(7, 4), 2.5);
    assert.equal(encounterMultiplier(10, 4), 2.5);
    assert.equal(encounterMultiplier(11, 4), 3);
    assert.equal(encounterMultiplier(14, 4), 3);
    assert.equal(encounterMultiplier(15, 4), 4);
  });

  test("shifts up a tier for a small party (1-2)", () => {
    assert.equal(encounterMultiplier(1, 2), 1.5);
    assert.equal(encounterMultiplier(2, 1), 2);
    assert.equal(encounterMultiplier(15, 2), 5);
  });

  test("shifts down a tier for a large party (6+)", () => {
    assert.equal(encounterMultiplier(1, 6), 0.5);
    assert.equal(encounterMultiplier(3, 8), 1.5);
    assert.equal(encounterMultiplier(15, 6), 3);
  });
});

describe("suggestEncounterDifficulty", () => {
  test("a lone weak monster against a higher-level party is trivial", () => {
    const result = suggestEncounterDifficulty([5, 5, 5, 5], [10]);
    assert.equal(result.totalMonsterXP, 10);
    assert.equal(result.adjustedXP, 10); // 1 monster, party of 4 -> x1
    assert.equal(result.difficulty, "trivial");
  });

  test("several monsters against a low-level party is deadly", () => {
    const result = suggestEncounterDifficulty([1, 1, 1, 1], [100, 100, 100, 100, 100]);
    assert.equal(result.totalMonsterXP, 500);
    assert.equal(result.adjustedXP, 1000); // 5 monsters, party of 4 -> x2
    assert.equal(result.partyThresholds.deadly, 400); // 100 * 4
    assert.equal(result.difficulty, "deadly");
  });

  test("classifies exactly at a threshold boundary as that tier", () => {
    // Party of 4 level 1: medium threshold is 200 (50 * 4). 1 monster -> x1 multiplier.
    const result = suggestEncounterDifficulty([1, 1, 1, 1], [200]);
    assert.equal(result.adjustedXP, 200);
    assert.equal(result.difficulty, "medium");
  });

  test("throws for a party level outside 1-20", () => {
    assert.throws(() => suggestEncounterDifficulty([21], [10]), /No XP threshold/);
  });
});

describe("totalXPEarned with teams", () => {
  test("a downed ally on the party's team pays no XP; a downed enemy does", () => {
    const base = { ac: 10, maxHp: 10, initiative: 10 };
    const encounter = new Encounter([
      { ...base, name: "Hero", hp: 10, isPersistedCharacter: true, xp: 0, team: "party" },
      { ...base, name: "Wolf", hp: 0, isPersistedCharacter: false, xp: 50, team: "party" },
      { ...base, name: "Goblin", hp: 0, isPersistedCharacter: false, xp: 25, team: "enemies" },
    ]);
    assert.equal(encounter.totalXPEarned(), 25);
  });
});

describe("turn order with downed combatants", () => {
  const base = { ac: 10, maxHp: 10, xp: 0 };
  const roster = () => new Encounter([
    { ...base, name: "Starter", hp: 10, initiative: 30, isPersistedCharacter: false, team: "enemies" },
    { ...base, name: "Dying Hero", hp: 0, initiative: 20, isPersistedCharacter: true, team: "party" },
    { ...base, name: "Dead Hero", hp: 0, initiative: 15, isPersistedCharacter: true, isDead: true, team: "party" },
    { ...base, name: "Downed Orc", hp: 0, initiative: 12, isPersistedCharacter: false, team: "enemies" },
    { ...base, name: "Ally", hp: 10, initiative: 10, isPersistedCharacter: true, team: "party" },
  ]);

  test("a downed-but-alive persisted character still gets a turn (to roll death saves)", () => {
    const encounter = roster();
    assert.equal(encounter.nextTurn().name, "Dying Hero");
  });

  test("a dead persisted character and a downed monster are skipped", () => {
    const encounter = roster();
    encounter.nextTurn();
    assert.equal(encounter.nextTurn().name, "Ally");
  });

  test("upcomingTurns uses the same rule", () => {
    assert.deepEqual(roster().upcomingTurns(3).map(t => t.combatant.name), ["Dying Hero", "Ally", "Starter"]);
  });
});

describe("opening turn", () => {
  test("a fight opens on the first combatant who takes a turn, not a dead hero", () => {
    const base = { ac: 10, maxHp: 10, xp: 0 };
    const encounter = new Encounter([
      { ...base, name: "Dead Fast", hp: 0, initiative: 25, isPersistedCharacter: true, isDead: true },
      { ...base, name: "Live", hp: 10, initiative: 10, isPersistedCharacter: true },
    ]);
    assert.equal(encounter.getCurrentTurn().name, "Live");
    assert.equal(encounter.round, 1);
  });
});

describe("combatant name suggestions", () => {
  test("a misspelled combatant name suggests the real one", () => {
    const encounter = new Encounter([
      { name: "Goblin Archer", ac: 13, hp: 7, maxHp: 7, initiative: 12, isPersistedCharacter: false, xp: 50 },
      { name: "Thorn", ac: 15, hp: 20, maxHp: 20, initiative: 8, isPersistedCharacter: true, xp: 0 },
    ]);
    assert.throws(() => encounter.applyDamage("Goblin Archr", 3), /Did you mean "Goblin Archer"\?/);
  });
});
