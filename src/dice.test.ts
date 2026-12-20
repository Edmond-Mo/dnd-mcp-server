import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  parseNotation,
  rollNotation,
  rollD20,
  rollCheck,
  rollDamage,
  uniformPick,
  roll4d6DropLowest,
  DiceNotationError,
  oracleResult,
  weightedPick,
  ORACLE_LIKELIHOODS,
} from "./dice.js";

describe("parseNotation", () => {
  test("handles implicit count and modifier", () => {
    assert.deepEqual(parseNotation("d20"), { count: 1, sides: 20, modifier: 0 });
    assert.deepEqual(parseNotation("3d6+2"), { count: 3, sides: 6, modifier: 2 });
    assert.deepEqual(parseNotation("2d4-1"), { count: 2, sides: 4, modifier: -1 });
  });

  test("rejects malformed notation", () => {
    assert.throws(() => parseNotation("d"), DiceNotationError);
    assert.throws(() => parseNotation("6"), DiceNotationError);
    assert.throws(() => parseNotation("101d6"), DiceNotationError);
    assert.throws(() => parseNotation("1d20+99999999999999999999"), DiceNotationError);
    assert.throws(() => parseNotation("1d20-1001"), DiceNotationError);
    assert.equal(parseNotation("1d20+1000").modifier, 1000);
  });
});

describe("rollNotation", () => {
  test("totals match individual rolls plus modifier", () => {
    const result = rollNotation("4d6+3");
    assert.equal(result.rolls.length, 4);
    for (const r of result.rolls) assert.ok(r >= 1 && r <= 6);
    assert.equal(result.total, result.rolls.reduce((a, b) => a + b, 0) + 3);
  });
});

describe("rollD20", () => {
  test("advantage keeps the higher of two rolls", () => {
    const result = rollD20({ advantage: true });
    assert.equal(result.rolls.length, 2);
    assert.equal(result.chosen, Math.max(...result.rolls));
  });

  test("disadvantage keeps the lower of two rolls", () => {
    const result = rollD20({ disadvantage: true });
    assert.equal(result.rolls.length, 2);
    assert.equal(result.chosen, Math.min(...result.rolls));
  });

  test("advantage and disadvantage cancel out to a normal roll", () => {
    const result = rollD20({ advantage: true, disadvantage: true });
    assert.equal(result.mode, "normal");
    assert.equal(result.rolls.length, 1);
  });
});

describe("rollCheck", () => {
  test("succeeds only when total meets or beats the DC", () => {
    const failing = rollCheck(999, { modifier: 0 });
    assert.equal(failing.success, false);
    const passing = rollCheck(-999, { modifier: 0 });
    assert.equal(passing.success, true);
  });
});

describe("rollDamage", () => {
  test("totals match individual rolls plus modifier", () => {
    const result = rollDamage("2d6+3");
    assert.equal(result.rolls.length, 2);
    assert.equal(result.total, result.rolls.reduce((a, b) => a + b, 0) + 3);
  });

  test("on a critical hit, doubles the dice, not the modifier", () => {
    const result = rollDamage("2d6+3", true);
    assert.equal(result.rolls.length, 4);
    for (const r of result.rolls) assert.ok(r >= 1 && r <= 6);
    assert.equal(result.total, result.rolls.reduce((a, b) => a + b, 0) + 3);
  });

  test("vulnerable doubles the total", () => {
    const result = rollDamage("2d6+3", false, true, false);
    const base = result.rolls.reduce((a, b) => a + b, 0) + result.modifier;
    assert.equal(result.total, base * 2);
  });

  test("resistant halves the total, rounded down", () => {
    const result = rollDamage("2d6+3", false, false, true);
    const base = result.rolls.reduce((a, b) => a + b, 0) + result.modifier;
    assert.equal(result.total, Math.floor(base / 2));
  });

  test("records which scaling it applied", () => {
    assert.equal(rollDamage("2d6+3").scaling, undefined);
    assert.equal(rollDamage("2d6+3", false, false, true).scaling, "resisted");
    assert.equal(rollDamage("2d6+3", false, true, false).scaling, "vulnerable");
    assert.equal(rollDamage("2d6+3", false, true, true).scaling, "resisted and vulnerable");
  });

  test("vulnerable and resistant: halve (round down) then double, so 7 becomes 6", (t) => {
    t.mock.method(Math, "random", () => 0); // every die rolls 1
    assert.equal(rollDamage("1d6+6", false, true, true).total, 6);
  });

  test("flatBonus defaults to 0 and is included in the reported result", () => {
    const result = rollDamage("2d6+3");
    assert.equal(result.flatBonus, 0);
  });

  test("flatBonus adds to the total on top of the notation's own modifier", () => {
    const result = rollDamage("2d6+3", false, false, false, 1);
    assert.equal(result.flatBonus, 1);
    assert.equal(result.total, result.rolls.reduce((a, b) => a + b, 0) + 3 + 1);
  });

  test("on a critical hit, flatBonus is not doubled (only the dice are)", () => {
    const result = rollDamage("2d6+3", true, false, false, 1);
    assert.equal(result.rolls.length, 4);
    assert.equal(result.total, result.rolls.reduce((a, b) => a + b, 0) + 3 + 1);
  });

  test("resistant halves flatBonus along with the rest of the total", () => {
    const result = rollDamage("2d6+3", false, false, true, 1);
    const base = result.rolls.reduce((a, b) => a + b, 0) + result.modifier + result.flatBonus;
    assert.equal(result.total, Math.floor(base / 2));
  });

  test("vulnerable doubles flatBonus along with the rest of the total", () => {
    const result = rollDamage("2d6+3", false, true, false, 1);
    const base = result.rolls.reduce((a, b) => a + b, 0) + result.modifier + result.flatBonus;
    assert.equal(result.total, base * 2);
  });
});

describe("roll4d6DropLowest", () => {
  test("drops the lowest die and does not mutate the reported rolls", () => {
    const result = roll4d6DropLowest();
    assert.equal(result.rolls.length, 4);
    for (const r of result.rolls) assert.ok(r >= 1 && r <= 6);
    assert.equal(result.dropped, Math.min(...result.rolls));
    assert.equal(result.kept.length, 3);
    assert.equal(result.total, result.kept.reduce((a, b) => a + b, 0));
    assert.equal(result.total + result.dropped, result.rolls.reduce((a, b) => a + b, 0));
  });
});

describe("rollDamage floor", () => {
  test("a big negative modifier never deals negative damage", () => {
    for (let i = 0; i < 20; i++) {
      assert.equal(rollDamage("1d2-5").total, 0);
      assert.equal(rollDamage("1d2-5", false, false, true).total, 0);
    }
  });
});

describe("uniformPick", () => {
  test("throws on an empty list instead of returning undefined", () => {
    assert.throws(() => uniformPick([]), /no entries/);
  });

  test("returns one of the entries", () => {
    assert.ok(["a", "b"].includes(uniformPick(["a", "b"])));
  });

  test("uses an injected rng", () => {
    assert.equal(uniformPick(["a", "b", "c"], () => 0.99), "c");
    assert.equal(uniformPick(["a", "b", "c"], () => 0), "a");
  });
});

describe("oracleResult", () => {
  test("six bands by distance from the threshold: even is 1-10 / 11-40 / 41-50 / 51-60 / 61-90 / 91-100", () => {
    const at = (roll: number) => oracleResult(roll, "even").answer;
    assert.deepEqual([1, 10, 11, 40, 41, 50, 51, 60, 61, 90, 91, 100].map(at), [
      "yes, and", "yes, and", "yes", "yes", "yes, but", "yes, but", "no, but", "no, but", "no", "no", "no, and", "no, and",
    ]);
  });

  test("likelihood shifts the yes threshold and the bands with it", () => {
    assert.equal(oracleResult(60, "likely").answer, "yes, but");
    assert.equal(oracleResult(56, "likely").answer, "yes");
    assert.equal(oracleResult(20, "unlikely").answer, "yes");
    assert.equal(oracleResult(31, "unlikely").answer, "no, but");
    assert.equal(oracleResult(87, "unlikely").answer, "no, and");
  });

  test("every likelihood: yes count equals its chance, and qualified answers are exactly 40 of 100", () => {
    for (const likelihood of ORACLE_LIKELIHOODS) {
      const answers = Array.from({ length: 100 }, (_, i) => oracleResult(i + 1, likelihood).answer);
      const count = (a: string) => answers.filter(x => x === a).length;
      const yes = count("yes, and") + count("yes") + count("yes, but");
      assert.equal(yes, oracleResult(1, likelihood).yesChance, likelihood);
      assert.equal(count("yes, and") + count("yes, but") + count("no, but") + count("no, and"), 40, likelihood);
    }
  });

  test("events fire on doubles whose digit is at or under chaos: exactly chaos per 100 rolls", () => {
    for (const chaos of [1, 5, 9]) {
      const events = Array.from({ length: 100 }, (_, i) => oracleResult(i + 1, "even", chaos)).filter(r => r.eventTriggered);
      assert.equal(events.length, chaos);
    }
    assert.equal(oracleResult(44, "even", 5).eventTriggered, true);
    assert.equal(oracleResult(66, "even", 5).eventTriggered, false);
    assert.equal(oracleResult(100, "even", 9).eventTriggered, false);
  });
});

describe("weightedPick", () => {
  const entries = ["a", "zero", "c"];
  const weight = (e: string) => ({ a: 1, zero: 0, c: 3 })[e]!;

  test("lands by cumulative weight, never on a zero weight", () => {
    assert.equal(weightedPick(entries, weight, () => 0), "a");
    assert.equal(weightedPick(entries, weight, () => 0.2499), "a");
    assert.equal(weightedPick(entries, weight, () => 0.25), "c");
    assert.equal(weightedPick(entries, weight, () => 0.9999999999), "c");
  });

  test("throws when nothing has weight", () => {
    assert.throws(() => weightedPick(["x"], () => 0), /no positively weighted/);
    assert.throws(() => weightedPick([], () => 1), /no positively weighted/);
  });
});

describe("fixed damage", () => {
  test("a plain number deals exactly that, with no dice to double on a crit", () => {
    assert.equal(rollDamage("1").total, 1);
    assert.equal(rollDamage("1", true).total, 1);
    assert.equal(rollDamage("3", false, false, true).total, 1);
    assert.deepEqual(rollDamage("2").rolls, []);
  });
});

describe("rollD20 critOn", () => {
  test("a 19 crits when critOn is 19, and only 20 does by default", () => {
    for (let i = 0; i < 500; i++) {
      const wide = rollD20({ critOn: 19 });
      assert.equal(wide.isCriticalHit, wide.chosen >= 19);
      const plain = rollD20({});
      assert.equal(plain.isCriticalHit, plain.chosen === 20);
    }
  });
});
