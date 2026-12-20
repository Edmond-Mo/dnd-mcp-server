import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { attackLine, checkLine, conditionsText, d20Text, damageText, deathSaveLine, encounterCheckLine, hpText, lootAllLine, oracleLine, rollText, turnLine } from "./summary.js";
import type { D20RollResult } from "./dice.js";

const d20 = (over: Partial<D20RollResult> = {}): D20RollResult => ({
  rolls: [14], chosen: 14, modifier: 5, total: 19, mode: "normal", isCriticalHit: false, isCriticalMiss: false, ...over,
});

describe("summary lines", () => {
  test("d20 text shows the die, modifier and total, plus advantage and nat notes", () => {
    assert.equal(d20Text(d20()), "d20 14 + 5 = 19");
    assert.equal(d20Text(d20({ rolls: [14, 6], mode: "advantage" })), "d20 [14, 6] adv → 14 + 5 = 19");
    assert.equal(d20Text(d20({ rolls: [20], chosen: 20, modifier: -1, total: 19, isCriticalHit: true })), "d20 20 - 1 = 19 (nat 20)");
  });

  test("rolls and damage show every die", () => {
    assert.equal(rollText({ notation: "3d6+2", rolls: [3, 4, 5], modifier: 2, total: 14 }), "3d6+2: [3, 4, 5] + 2 = 14");
    assert.equal(
      damageText({ notation: "1d8+3", rolls: [4, 6], modifier: 3, critical: true, flatBonus: 1, total: 14 }),
      "14 crit (1d8+3: [4, 6] + 3 + 1)",
    );
    // Scaled damage shows the pre-scaling sum, so the arithmetic adds up.
    const base = { notation: "1d8+3", rolls: [4], modifier: 3, critical: false, flatBonus: 0 };
    assert.equal(damageText({ ...base, total: 3, scaling: "resisted" }), "3 (1d8+3: [4] + 3 = 7, halved)");
    assert.equal(damageText({ ...base, total: 14, scaling: "vulnerable" }), "14 (1d8+3: [4] + 3 = 7, doubled)");
    assert.equal(damageText({ ...base, total: 0, scaling: "immune" }), "0 (1d8+3: [4] + 3 = 7, immune)");
  });

  test("checks and attacks", () => {
    assert.equal(checkLine("Thorn athletics check", { roll: d20(), dc: 15, success: true }), "Thorn athletics check: d20 14 + 5 = 19 vs DC 15 → success");
    assert.equal(attackLine("Thorn", { roll: d20(), targetAC: 20, hit: false, damage: null }, "Goblin"), "Thorn attacks Goblin: d20 14 + 5 = 19 vs AC 20 → miss");
    assert.equal(
      attackLine("Thorn", { roll: d20(), targetAC: 15, hit: true, damage: { notation: "1d8+3", rolls: [4], modifier: 3, critical: false, flatBonus: 0, total: 7 } }),
      "Thorn attacks: d20 14 + 5 = 19 vs AC 15 → hit, 7 (1d8+3: [4] + 3) damage",
    );
  });

  test("a crit on 19 says crit but not nat 20; an automatic crit says critical hit", () => {
    const dmg = { notation: "1d8+3", rolls: [4, 6], modifier: 3, critical: true, flatBonus: 0, total: 13 };
    assert.equal(
      attackLine("Thorn", { roll: d20({ rolls: [19], chosen: 19, total: 24, isCriticalHit: true }), targetAC: 15, hit: true, damage: dmg }),
      "Thorn attacks: d20 19 + 5 = 24 vs AC 15 → critical hit, 13 crit (1d8+3: [4, 6] + 3) damage",
    );
    assert.equal(
      attackLine("Thorn", { roll: d20(), targetAC: 15, hit: true, damage: dmg }),
      "Thorn attacks: d20 14 + 5 = 19 vs AC 15 → critical hit, 13 crit (1d8+3: [4, 6] + 3) damage",
    );
  });

  test("hp marks bloodied and down", () => {
    assert.equal(hpText("Goblin", 7, 7), "Goblin: 7/7 HP");
    assert.equal(hpText("Goblin", 3, 7), "Goblin: 3/7 HP, bloodied");
    assert.equal(hpText("Goblin", 0, 7), "Goblin: 0/7 HP, down");
  });

  test("conditions, death saves and turns", () => {
    assert.equal(conditionsText("Thorn", [{ name: "Poisoned", roundsRemaining: 2 }, { name: "Exhaustion", level: 2 }]), "Thorn conditions: Poisoned (2 rds), Exhaustion 2");
    assert.equal(conditionsText("Thorn", []), "Thorn conditions: none");
    assert.equal(deathSaveLine("Thorn", d20({ chosen: 12, modifier: 0, total: 12 }), { hp: 0, successes: 3, failures: 1, isDead: false }), "Thorn death save: d20 12 = 12 vs DC 10 → is stable");
    assert.equal(
      turnLine({ round: 2, current: { name: "Goblin", hp: 7, maxHp: 7 }, upcoming: [{ name: "Thorn" }, { name: "Pike" }], combatOver: false }),
      "Round 2: Goblin's turn (7/7 HP). Next: Thorn, Pike.",
    );
    assert.match(turnLine({ round: 3, current: { name: "Thorn", hp: 5, maxHp: 12 }, upcoming: [], combatOver: true }), /combat is over/);
    assert.doesNotMatch(turnLine({ round: 3, current: { name: "Thorn", hp: 0, maxHp: 12 }, upcoming: [], combatOver: true, partyDefeated: true }), /award XP/);
  });
});

describe("oracleLine", () => {
  const base = { roll: 44, likelihood: "very_likely" as const, yesChance: 85, answer: "yes" as const, chaos: 5, eventTriggered: false };

  test("the answer alone, then with an event and a price", () => {
    assert.equal(oracleLine("Is it locked?", base), 'Oracle (very likely): "Is it locked?" d100 44 → yes.');
    const event = { focus: "npc_acts" as const, referent: { kind: "npc" as const, name: "Sera", disposition: "wary" }, spark: { verb: "Betray", noun: "Supplies" }, guidance: "" };
    assert.equal(
      oracleLine("Q?", { ...base, answer: "no, and", eventTriggered: true, randomEvent: event, price: [{ category: "It is harmful" }] }),
      'Oracle (very likely): "Q?" d100 44 → no, and. Price: It is harmful. Event (chaos 5): npc acts | spark: Betray / Supplies',
    );
    const place = { focus: "location_shifts" as const, referent: { kind: "location" as const, name: "Old Mill" }, spark: { verb: "Betray", noun: "Supplies" }, guidance: "" };
    assert.match(oracleLine("Q?", { ...base, eventTriggered: true, randomEvent: place }), /location shifts → Old Mill \|/);
  });
});

describe("lootAllLine", () => {
  test("one line for every body, the taker named once when anything was found", () => {
    const empty = { creature: "Wolf", items: [], gp: 0 };
    assert.equal(lootAllLine([{ creature: "Goblin 1", items: [], gp: 3 }, empty], "Mira"), "Goblin 1 carried: 3 gp; Wolf carried: nothing of value → Mira");
    assert.equal(lootAllLine([empty], "Mira"), "Wolf carried: nothing of value");
  });
});

describe("encounterCheckLine", () => {
  test("a gathering thread reads as signs, not a new threat", () => {
    const check = { tempo: "steady", chance: 4, d20: 3, chained: false, d8: 7, outcome: "thread", clock: {} as never,
      thread: { kind: "gathering", quest: "Supply Lines", text: "Raids start covering for each other.", guidance: "" } } as never
    assert.match(encounterCheckLine(check), /d8 7: signs of a gathering threat$/)
  })
})
