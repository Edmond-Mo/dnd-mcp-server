import "./testDataDir.js"
import { describe, test } from "node:test";
import { save, deleteCharacter } from "./characterStore.js";
import assert from "node:assert/strict";
import { Character } from "./character.js";
import { Campaign } from "./campaign.js";
import { awardXP, payQuestXP, questXP, xpAwardsTable } from "./party.js";
import { XP_THRESHOLDS_BY_LEVEL } from "./encounter.js";

const scores = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 };

function setup() {
  const thief = new Character({ name: "Thief", abilityScores: scores, maxHP: 10, ac: 10, level: 1 });
  const vet = new Character({ name: "Vet", abilityScores: scores, maxHP: 30, ac: 15, level: 5 });
  const byName: Record<string, Character> = { thief, vet };
  const saved: string[] = [];
  return {
    thief,
    vet,
    saved,
    load: (n: string) => {
      const c = byName[n.toLowerCase()];
      if (!c) throw new Error(`Character "${n}" does not exist.`);
      return c;
    },
    persist: (c: Character) => saved.push(c.name),
  };
}

describe("awardXP", () => {
  test("difficulty pays each character their own level's threshold, and logs it", () => {
    const { thief, vet, saved, load, persist } = setup();
    const campaign = new Campaign({ name: "Test Award" });
    const result = awardXP(campaign, { names: ["Thief", "Vet"], difficulty: "medium", reason: "talked past the gate" }, load, persist);
    assert.equal(thief.xp, 50);
    assert.equal(vet.xp, 500);
    assert.deepEqual(saved, ["Thief", "Vet"]);
    assert.match(campaign.log.at(-1)!.text, /Thief \+50, Vet \+500 -- talked past the gate/);
    assert.equal(result.awards[0].readyToLevel, false);
  });

  test("flags a character whose XP reached the next level, and pays a repeated name once", () => {
    const { thief, load, persist } = setup();
    const result = awardXP(null, { names: ["Thief", "thief"], amount: 300, reason: "milestone" }, load, persist);
    assert.equal(thief.xp, 300);
    assert.equal(result.awards.length, 1);
    assert.equal(result.awards[0].readyToLevel, true);
    assert.equal(result.logEntry, undefined);
  });

  test("a flat award is capped at twice a deadly fight, or enough to reach the next level", () => {
    const { thief, vet, load, persist } = setup();
    assert.throws(() => awardXP(null, { names: ["Thief"], amount: 301, reason: "x" }, load, persist), /at most 300/);
    assert.equal(thief.xp, 0);
    vet.xp = 13_000; // 1,000 short of level 6, so twice a deadly fight (2,200 at level 5) is the larger cap
    const vetCap = 2 * XP_THRESHOLDS_BY_LEVEL[5].deadly;
    assert.throws(() => awardXP(null, { names: ["Vet"], amount: vetCap + 1, reason: "x" }, load, persist), /at most 2200/);
    awardXP(null, { names: ["Thief"], amount: 300, reason: "milestone" }, load, persist);
    assert.equal(thief.xp, 300);
  });

  test("a missing character saves nobody", () => {
    const { thief, saved, load, persist } = setup();
    assert.throws(() => awardXP(null, { names: ["Thief", "Ghost"], amount: 10, reason: "x" }, load, persist), /does not exist/);
    assert.deepEqual(saved, []);
    assert.equal(thief.xp, 0);
  });

  test("refuses both or neither of amount/difficulty, and an empty party", () => {
    const { load, persist } = setup();
    assert.throws(() => awardXP(null, { names: ["Thief"], reason: "x" }, load, persist), /exactly one/);
    assert.throws(() => awardXP(null, { names: ["Thief"], amount: 5, difficulty: "easy", reason: "x" }, load, persist), /exactly one/);
    assert.throws(() => awardXP(new Campaign({ name: "Empty" }), { amount: 5, reason: "x" }, load, persist), /party is empty/);
  });

  test("with no names, the dead party member is not paid", () => {
    const alive = new Character({ name: "AwardXP Alive", abilityScores: scores, maxHP: 10, ac: 10, level: 1 });
    const dead = new Character({ name: "AwardXP Dead", abilityScores: scores, maxHP: 10, ac: 10, level: 1 });
    dead.hp = 0;
    dead.deathSaveFailures = 3;
    save(alive);
    save(dead);
    try {
      const campaign = new Campaign({ name: "Test Dead Award" });
      campaign.partyMembers = [alive.name, dead.name];
      const saved: string[] = [];
      const result = awardXP(campaign, { difficulty: "medium", reason: "x" }, undefined, c => saved.push(c.name));
      assert.deepEqual(result.awards.map(a => a.name), [alive.name]);
      assert.deepEqual(saved, [alive.name]);
      campaign.partyMembers = [dead.name];
      assert.throws(() => awardXP(campaign, { amount: 5, reason: "x" }, undefined, () => {}), /all dead/);
    } finally {
      deleteCharacter(alive.name);
      deleteCharacter(dead.name);
    }
  });
});

describe("quest XP (paid by the server from upsert_quest's recorded changes)", () => {
  const threatQuest = (kind?: "villain" | "mcguffin" | "aftermath") => ({
    name: "The Long Night", status: "active" as const, notes: "n", escalationStages: ["a", "b", "c", "d"], escalationStage: 3, ...(kind ? { kind } : {}),
  });

  test("completing a quest pays once, by its kind; failing pays nothing", () => {
    const campaign = new Campaign({ name: "Quest Pay", quests: [threatQuest("villain"), { name: "Lost Cat", status: "active", notes: "n" }] });
    const villain = campaign.quests[0];
    campaign.updateQuest(villain.name, { status: "completed" });
    assert.deepEqual(questXP(campaign, villain, { status: "active", escalationStage: 3 }).map(p => p.difficulty), [xpAwardsTable().completion.villain]);
    assert.equal(villain.xpPaid, true);
    // Reopened and completed again: already paid.
    campaign.updateQuest(villain.name, { status: "active" });
    campaign.updateQuest(villain.name, { status: "completed" });
    assert.deepEqual(questXP(campaign, villain, { status: "active", escalationStage: 3 }), []);
    const cat = campaign.quests[1];
    campaign.updateQuest(cat.name, { status: "failed" });
    assert.deepEqual(questXP(campaign, cat, { status: "active" }), []);
    campaign.updateQuest(cat.name, { status: "active" });
    campaign.updateQuest(cat.name, { status: "completed" });
    assert.deepEqual(questXP(campaign, cat, { status: "active" }).map(p => p.difficulty), [xpAwardsTable().completion.plain]);
  });

  test("pushing a threat back pays per stage below the lowest yet; advancing and re-lowering pay nothing", () => {
    const campaign = new Campaign({ name: "Push Back", quests: [threatQuest()] });
    const quest = campaign.quests[0];
    campaign.updateQuest(quest.name, { escalationStage: 4 });
    assert.deepEqual(questXP(campaign, quest, { status: "active", escalationStage: 3 }), []);
    campaign.updateQuest(quest.name, { escalationStage: 2 });
    assert.deepEqual(questXP(campaign, quest, { status: "active", escalationStage: 4 }).map(p => p.reason), [
      'pushed "The Long Night" back to stage 3', 'pushed "The Long Night" back to stage 2',
    ]);
    campaign.updateQuest(quest.name, { escalationStage: 3 });
    assert.deepEqual(questXP(campaign, quest, { status: "active", escalationStage: 2 }), []);
    campaign.updateQuest(quest.name, { escalationStage: 2 });
    assert.deepEqual(questXP(campaign, quest, { status: "active", escalationStage: 3 }), []);
    campaign.updateQuest(quest.name, { escalationStage: 1 });
    assert.equal(questXP(campaign, quest, { status: "active", escalationStage: 2 }).length, 1);
  });

  test("payQuestXP pays the living party through awardXP, and says so when there is no party", () => {
    const hero = new Character({ name: "Quest Payee", abilityScores: scores, maxHP: 10, ac: 10, level: 1 });
    save(hero);
    try {
      const campaign = new Campaign({ name: "Pay Party", partyMembers: ["Quest Payee"], quests: [threatQuest("mcguffin")] });
      const quest = campaign.quests[0];
      campaign.updateQuest(quest.name, { status: "completed" });
      const result = payQuestXP(campaign, quest, { status: "active", escalationStage: 3 });
      assert.equal(result.paid[0].awards[0].xpGained, XP_THRESHOLDS_BY_LEVEL[1][xpAwardsTable().completion.mcguffin]);
      assert.equal(campaign.xpAwardsThisSession(), 1);
      campaign.closeSession("done");
      assert.equal(campaign.xpAwardsThisSession(), 0);

      const empty = new Campaign({ name: "No Party", quests: [threatQuest()] });
      empty.updateQuest("The Long Night", { status: "completed" });
      assert.match(payQuestXP(empty, empty.quests[0], { status: "active" }).skipped!, /no XP paid/);
    } finally {
      deleteCharacter("Quest Payee");
    }
  });

  test("lore/xp-awards.json names a real difficulty for every quest kind", () => {
    const table = xpAwardsTable();
    const difficulties = ["easy", "medium", "hard", "deadly"];
    for (const kind of ["plain", "villain", "mcguffin", "aftermath"] as const) assert.ok(difficulties.includes(table.completion[kind]), kind);
    assert.ok(difficulties.includes(table.stagePushedBack));
  });
});
