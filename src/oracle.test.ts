import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Campaign } from "./campaign.js";
import { askOracle, oracleCandidates, pickPrices, rollOracleEvent, ORACLE_EVENT_PREFIX, type OracleCandidates } from "./oracle.js";
import { oracleLine } from "./summary.js";
import { readJson } from "./atomicWrite.js";

/** An rng that returns these values in order, then 0. */
const seq = (...xs: number[]) => () => xs.shift() ?? 0;
const none: OracleCandidates = { npcs: [], quests: [], secrets: [], locations: [], recentEvents: [] };

describe("askOracle", () => {
  test("a chaos-gated double fires an event; with no campaign it falls back to an unnamed focus", () => {
    const result = askOracle("even", 5, undefined, seq(0.435)); // d100 44
    assert.equal(result.roll, 44);
    assert.ok(result.randomEvent);
    assert.ok(["pc_fortune", "current_context"].includes(result.randomEvent.focus));
    assert.equal(result.randomEvent.referent, undefined);
    assert.ok(result.logLine?.startsWith(ORACLE_EVENT_PREFIX));
  });

  test("no event above chaos, and no logLine without one", () => {
    const result = askOracle("even", 3, none, seq(0.435)); // 44, digit 4 > chaos 3
    assert.equal(result.randomEvent, undefined);
    assert.equal(result.logLine, undefined);
  });

  test("a price comes only with 'no, and'", () => {
    assert.equal(askOracle("even", 5, none, seq(0.945)).answer, "no, and"); // 95
    assert.ok(askOracle("even", 5, none, seq(0.945)).price!.length >= 1);
    assert.equal(askOracle("even", 5, none, seq(0.595)).price, undefined); // 60, "no, but"
  });

  test("a secret is only hinted: guidance says so, and its text stays out of the logLine and the player's line", () => {
    const candidates = { ...none, secrets: ["The duke is a vampire"] };
    const result = askOracle("even", 5, candidates, seq(0.435, 0)); // focus roll 0 → the only non-empty list, secrets
    assert.deepEqual(result.randomEvent?.referent, { kind: "secret", text: "The duke is a vampire" });
    assert.match(result.randomEvent!.guidance, /do not reveal/);
    assert.ok(!result.logLine!.includes("vampire"));
    assert.ok(!oracleLine("Anyone watching?", result).includes("vampire"));
  });

  test("lines and veils are echoed with an event", () => {
    const constraints = { lines: ["harm to children"], veils: [] };
    assert.deepEqual(askOracle("even", 5, { ...none, constraints }, seq(0.435)).constraints, constraints);
  });
});

describe("rollOracleEvent", () => {
  const npcs = [{ name: "Sera", disposition: "wary" }, { name: "Bram", disposition: "friendly" }];

  test("an NPC a recent oracle event picked is weighted down", () => {
    // focus roll 0 → npc_acts; referent roll 0.45 of total weight: Sera at full weight, Bram once Sera is penalized
    assert.equal((rollOracleEvent({ ...none, npcs }, seq(0, 0.45)).referent as { name: string }).name, "Sera");
    const recentEvents = [`${ORACLE_EVENT_PREFIX} Sera (npc_acts) | Betray / Supplies`];
    assert.equal((rollOracleEvent({ ...none, npcs, recentEvents }, seq(0, 0.45)).referent as { name: string }).name, "Bram");
  });

  test("a name only matches as a whole word", () => {
    const candidates = { ...none, npcs: [{ name: "Al", disposition: "x" }, { name: "Bo", disposition: "y" }], recentEvents: [`${ORACLE_EVENT_PREFIX} Alley (location_shifts) | A / B`] };
    assert.equal((rollOracleEvent(candidates, seq(0, 0.3)).referent as { name: string }).name, "Al");
  });

  test("an NPC's motive goes into the guidance", () => {
    const event = rollOracleEvent({ ...none, npcs: [{ name: "Sera", disposition: "wary", motive: "wants the toll" }] }, seq(0, 0));
    assert.match(event.guidance, /Sera.*wants the toll/);
  });
});

describe("oracleCandidates", () => {
  test("active quests with their next stage, unrevealed secrets, and only oracle-event log lines", () => {
    const campaign = new Campaign({
      name: "Oracle Candidates Test",
      quests: [
        { name: "Stop the cult", status: "active", notes: "", escalationStages: ["Rumors", "Abductions", "Ritual"], escalationStage: 1 },
        { name: "Old job", status: "completed", notes: "" },
      ],
      secrets: [{ text: "hidden", revealed: false }, { text: "known", revealed: true }],
      log: [{ timestamp: "t", text: "Sera came by" }, { timestamp: "t", text: `${ORACLE_EVENT_PREFIX} Sera (npc_acts) | A / B` }],
      linesAndVeils: { lines: [], veils: [] },
    });
    const c = oracleCandidates(campaign);
    assert.deepEqual(c.quests, [{ name: "Stop the cult", nextStage: "Abductions" }]);
    assert.deepEqual(c.secrets, ["hidden"]);
    assert.equal(c.recentEvents.length, 1);
    assert.equal(c.constraints, undefined);
  });

  test("a quest that already moved this session is only foreshadowed; an open one may move", () => {
    const campaign = new Campaign({
      name: "Oracle Cap Test",
      quests: [{ name: "Stop the cult", status: "active", notes: "", escalationStages: ["Rumors", "Abductions", "Ritual", "End"], escalationStage: 1, movedThisSession: true }],
    });
    const held = rollOracleEvent(oracleCandidates(campaign), seq(0)); // focus roll 0 → quests, the only non-empty list
    assert.equal(held.guidance, `Show a sign that "Stop the cult" is gathering (next: Abductions): don't move it on.`);
    campaign.closeSession("Done.");
    assert.match(rollOracleEvent(oracleCandidates(campaign), seq(0)).guidance, /^Move "Stop the cult" forward/);
  });

  test("a defeated NPC can't act", () => {
    const campaign = new Campaign({
      name: "Oracle Dead Test",
      npcs: [
        { name: "Sera", description: "", disposition: "friendly" },
        { name: "Grash", description: "", disposition: "hostile", lastSeen: "Defeated in the party's last encounter." },
        { name: "Old Tom", description: "", disposition: "dead" },
      ],
    });
    assert.deepEqual(oracleCandidates(campaign).npcs.map(n => n.name), ["Sera"]);
  });
});

describe("pickPrices", () => {
  test("the table's extreme returns two different prices", () => {
    const prices = pickPrices(seq(0, 0, 0)); // first roll lands on the "roll twice" row
    assert.equal(prices.length, 2);
    assert.notEqual(prices[0].category, prices[1].category);
    assert.ok(prices.every(p => p.category !== "roll_twice"));
  });
});

test("the spark word file holds 100 unique verbs and nouns with its license", () => {
  const words = readJson<{ _license: string; verbs: string[]; nouns: string[] }>(new URL("../lore/oracle-words.json", import.meta.url).pathname);
  assert.equal(new Set(words.verbs).size, 100);
  assert.equal(new Set(words.nouns).size, 100);
  assert.match(words._license, /Creative Commons Attribution 4.0/);
});

describe("rolled likelihood", () => {
  test("odds 'roll' lets the dice pick the likelihood, and the player's line says so", () => {
    const result = askOracle("roll", 5, none, seq(0.5, 0.1)); // bell middle → even; d100 11
    assert.equal(result.likelihood, "even");
    assert.equal(result.likelihoodRolled, true);
    assert.match(oracleLine("Is it locked?", result), /^Oracle \(rolled: even\)/);
  });

  test("a lean moves the roll one step, clamped at the ends", () => {
    assert.equal(askOracle("roll_leaning_yes", 5, none, seq(0.5)).likelihood, "likely");
    assert.equal(askOracle("roll_leaning_no", 5, none, seq(0.5)).likelihood, "unlikely");
    assert.equal(askOracle("roll_leaning_yes", 5, none, seq(0.99)).likelihood, "very_likely");
    assert.equal(askOracle("roll_leaning_no", 5, none, seq(0)).likelihood, "very_unlikely");
  });

  test("a fixed likelihood passes through and isn't marked rolled", () => {
    const result = askOracle("likely", 5, none, seq(0.5));
    assert.equal(result.likelihood, "likely");
    assert.equal(result.likelihoodRolled, false);
    assert.match(oracleLine("Q?", result), /^Oracle \(likely\)/);
  });
});
