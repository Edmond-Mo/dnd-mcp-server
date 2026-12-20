import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Campaign, campaignBrief, wanderersFor, type Quest } from "./campaign.js";
import { loadCampaignSeed, villainArc } from "./campaignSeed.js";
import type { Rng } from "./dice.js";
import { findBBEG } from "./lore.js";
import { newClock } from "./encounterClock.js";
import { assertWanderers, fitsWanderers, rollEncounter } from "./randomTables.js";
import { SPACING_LATE, advanceThreats, runEncounterCheck } from "./threats.js";

// The party's levels: a successor threat is picked against them.
const party = [20];
const seeded = (id = "blackthorns-secret") => new Campaign({ name: "Threat Test", ...loadCampaignSeed(id) });
/** A campaign whose only threat is Ashkar Vell (who has lieutenants), finished at `stage`. */
function afterAshkar(stage: number, status: "completed" | "failed" = "completed") {
  const campaign = new Campaign({ name: "Heirs", tone: "mystery" });
  const arc = villainArc(findBBEG("Ashkar Vell"));
  campaign.addArc(arc);
  campaign.updateQuest(arc.quest.name, { status, escalationStage: stage });
  return { campaign, arc };
}
/** A small seeded random source, so every run sees the same rolls. */
function seededRng(seed: number): Rng {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const threat = (name: string, extra: Partial<Quest> = {}): Quest =>
  ({ name, status: "active", notes: "", escalationStages: ["one", "two", "three", "four"], escalationStage: 1, ...extra });

describe("advanceThreats", () => {
  test("an active threat moves one stage on the dice, and the log says so", () => {
    const campaign = seeded();
    const quest = campaign.quests[0];
    const before = quest.escalationStage!;
    const result = advanceThreats(campaign, party, () => 0);
    assert.equal(result.kind, "escalation");
    assert.equal(quest.escalationStage, before + 1);
    assert.equal(result.kind === "escalation" && result.text, quest.escalationStages![before]);
    assert.equal(campaign.log.at(-1)!.text, `Threat advanced: ${quest.name} ${before + 1}/4: ${quest.escalationStages![before]}`);
  });

  test("a threat at its last stage comes to a head instead of growing", () => {
    const campaign = seeded();
    campaign.updateQuest(campaign.quests[0].name, { escalationStage: 4 });
    const result = advanceThreats(campaign, party, () => 0);
    assert.equal(result!.kind, "climax");
    assert.equal(campaign.quests.length, 1);
    assert.equal(campaign.quests[0].climaxed, true);
    assert.match(campaign.log.at(-1)!.text, /^Threat came to a head: /);
    // The climax comes once: with no other threat, a later thread has nothing to tell.
    assert.equal(advanceThreats(campaign, party, () => 0), undefined);
  });

  test("a climaxed threat is passed by for another active one", () => {
    const campaign = new Campaign({ name: "Two", quests: [threat("Done", { escalationStage: 4, climaxed: true }), threat("Other")] });
    const result = advanceThreats(campaign, party, () => 0);
    assert.equal(result!.kind === "escalation" && result!.quest, "Other");
  });

  test("a held thread gives signs and changes only their count; the next session it moves and the count resets", () => {
    const campaign = seeded("the-gathering-warbands");
    const quest = campaign.quests[0];
    campaign.updateQuest(quest.name, { movedThisSession: true });
    const before = structuredClone(campaign.toJSON());
    const result = advanceThreats(campaign, party, () => 0);
    assert.equal(result!.kind, "gathering");
    assert.equal(result!.text, quest.escalationStages![1]);
    assert.equal(quest.signsShown, 1);
    before.quests[0].signsShown = 1;
    assert.deepEqual(structuredClone(campaign.toJSON()), before);
    campaign.closeSession("Done.");
    assert.equal(advanceThreats(campaign, party, () => 0)!.kind, "escalation");
    assert.equal(quest.signsShown, 0); // reset with the stage
  });

  test("a held threat gives at most 2 signs per stage, then the thread is quiet", () => {
    const campaign = new Campaign({ name: "Held", quests: [threat("Villain", { movedThisSession: true })] });
    const results = Array.from({ length: 40 }, () => advanceThreats(campaign, party, () => 0));
    assert.equal(results.filter(r => r?.kind === "gathering").length, 2);
    assert.ok(results.slice(2).every(r => r === undefined));
  });

  test("a linked MacGuffin is foreshadowed too, not only its villain", () => {
    const campaign = new Campaign({ name: "Linked", quests: [threat("Villain", { movedThisSession: true }), threat("The Box", { movedThisSession: true, partOf: "Villain" })] });
    const signs = Array.from({ length: 40 }, () => advanceThreats(campaign, party, () => 0)).filter(r => r?.kind === "gathering").map(r => r!.quest);
    assert.deepEqual(signs, ["Villain", "The Box", "Villain", "The Box"]);
  });

  test("threats take turns, least recently moved first, and a quest shares its turn with its partOf children", () => {
    const campaign = new Campaign({ name: "Turns", quests: [threat("Parent"), threat("Child", { partOf: "Parent" }), threat("Other")] });
    const order = Array.from({ length: 5 }, () => advanceThreats(campaign, party, () => 0)!.quest);
    assert.deepEqual(order, ["Parent", "Other", "Child", "Other", "Parent"]);
  });

  test("with the villain beaten, a successor threat joins the campaign", () => {
    const campaign = seeded();
    campaign.setMcGuffinChance(0);
    campaign.updateQuest(campaign.quests[0].name, { status: "completed" });
    assert.equal(campaignBrief(campaign, []).activeThreats, 0);
    const result = advanceThreats(campaign, party, () => 0.3);
    assert.equal(result.kind, "new_threat");
    assert.equal(campaignBrief(campaign, []).activeThreats, 1);
    assert.equal(campaign.log.at(-1)!.text, `New threat: ${result!.quest}`);
  });

  test("a surviving lieutenant inherits the stages the villain never reached", () => {
    const { campaign, arc } = afterAshkar(2);
    const result = advanceThreats(campaign, party, () => 0);
    assert.equal(result.kind === "new_threat" && result.source, "lieutenant");
    const quest = campaign.quests.find(q => q.name === result.quest)!;
    assert.deepEqual(quest.escalationStages, arc.quest.escalationStages!.slice(2));
    assert.equal(quest.escalationStage, 1);
  });

  test("a lieutenant the party defeated in a fight inherits nothing", () => {
    const { campaign } = afterAshkar(2);
    // What end_encounter's markDefeatedNPCs writes for a fallen NPC.
    for (const npc of campaign.npcs) campaign.updateNPC(npc.name, { lastSeen: "Defeated in the party's last encounter." });
    const result = advanceThreats(campaign, party, () => 0);
    assert.notEqual(result.kind === "new_threat" && result.source, "lieutenant");
  });

  test("an aftermath is named after the fallen villain, and starts from the party's level", () => {
    const { campaign } = afterAshkar(4);
    const result = advanceThreats(campaign, party, () => 0.99);
    assert.equal(result.kind === "new_threat" && result.source, "aftermath");
    const quest = campaign.quests.find(q => q.name === result.quest)!;
    assert.ok(!JSON.stringify(quest).includes("{villain}"));
    assert.ok(quest.notes.includes("Ashkar Vell"));
    assert.equal(quest.kind, "aftermath");
    assert.deepEqual(quest.levelRange, [20, 20]);
  });

  test("a villain who won (the quest failed) gets a sequel of their victory, once", () => {
    const { campaign } = afterAshkar(4, "failed");
    const result = advanceThreats(campaign, [6], () => 0);
    assert.equal(result!.kind === "new_threat" && result!.source, "villain_won");
    const quest = campaign.quests.find(q => q.name === result!.quest)!;
    assert.equal(quest.villain, "Ashkar Vell");
    assert.equal(quest.kind, "villain");
    assert.deepEqual(quest.levelRange, [6, 10]);
    assert.ok(quest.notes.includes("Ashkar Vell") && !JSON.stringify(quest).includes("{villain}"));
    // Beaten at last: the next successor is an ordinary one.
    campaign.updateQuest(quest.name, { status: "completed" });
    const next = advanceThreats(campaign, [6], () => 0.99);
    assert.notEqual(next!.kind === "new_threat" && next!.source, "villain_won");
  });

  test("a claimed MacGuffin is no fallen villain: no aftermath or heir follows it", () => {
    const campaign = new Campaign({ name: "Claimed", tone: "mystery", quests: [threat("The Box", { status: "completed", progress: { marked: 3, needed: 3 }, villain: "Ashkar Vell" })] });
    for (const r of [0, 0.5, 0.99]) {
      const fresh = new Campaign(campaign.toJSON());
      const result = advanceThreats(fresh, party, () => r);
      assert.equal(result!.kind === "new_threat" && result!.source, "villain");
    }
  });

  test("a later aftermath builds on the fallen villain, not on an earlier aftermath", () => {
    const { campaign } = afterAshkar(4);
    const first = advanceThreats(campaign, party, () => 0.99)!;
    campaign.updateQuest(first.quest, { status: "completed" });
    const second = advanceThreats(campaign, party, () => 0.99);
    assert.equal(second.kind === "new_threat" && second.source, "aftermath");
    const quest = campaign.quests.find(q => q.name === second.quest)!;
    assert.ok(!quest.notes.includes("the power behind"), quest.notes);
    assert.ok(quest.notes.includes("Ashkar Vell"), quest.notes);
  });

  test("a new villain fits the campaign's tone", () => {
    const campaign = seeded();
    campaign.updateQuest(campaign.quests[0].name, { status: "completed" });
    const result = advanceThreats(campaign, party, () => 0.1);
    assert.equal(result!.kind === "new_threat" && result!.source, "villain");
    assert.equal(findBBEG((result as { villain: string }).villain).tone, campaign.tone);
    assert.ok(campaign.quests.find(q => q.name === result!.quest)!.levelRange);
  });
});

describe("campaign tone", () => {
  test("a seeded campaign records its tone, and an older save reads it from the premise", () => {
    const campaign = seeded();
    assert.equal(campaign.tone, "gothic-horror");
    const { tone: _tone, ...old } = campaign.toJSON();
    assert.equal(new Campaign(old).tone, "gothic-horror");
  });
});

describe("recent picks across campaigns", () => {
  test("a successor villain picked lately in another campaign is skipped", () => {
    const first = advanceThreats(new Campaign({ name: "A", tone: "mystery" }), party, () => 0)!;
    assert.equal(first.kind === "new_threat" && first.source, "villain");
    const second = advanceThreats(new Campaign({ name: "B", tone: "mystery" }), party, () => 0, { villains: [first.kind === "new_threat" ? first.villain! : ""] })!;
    assert.ok(second.kind === "new_threat" && second.villain && second.villain !== (first as { villain?: string }).villain);
  });
});

describe("runEncounterCheck", () => {
  test("a story-thread result changes the campaign and the clock is kept on it", () => {
    const campaign = seeded();
    const stage = campaign.quests[0].escalationStage!;
    // d20 1 (no fight), d8 8 (thread), then the threat pick.
    const seq = [0, 0.99];
    const result = runEncounterCheck(campaign, party, {}, () => seq.shift() ?? 0);
    assert.equal(result.thread!.kind, "escalation");
    assert.equal(campaign.quests[0].escalationStage, stage + 1);
    assert.equal(campaign.encounterClock!.quietChecks, 1);
  });

  test("chaos doesn't change what an empty check turns up", () => {
    const campaign = seeded();
    campaign.setChaos(9);
    // d20 1 (no fight), d8 5 (stranger), then the stranger's rolls.
    const seq = [0, 4.5 / 8];
    const result = runEncounterCheck(campaign, party, {}, () => seq.shift() ?? 0);
    assert.equal(result.outcome, "stranger");
    assert.equal(result.thread, undefined);
  });

  test("with every threat past its climax, a thread is quiet, never a stranger", () => {
    const campaign = new Campaign({ name: "Over", quests: [threat("Done", { escalationStage: 4, climaxed: true })] });
    const seq = [0, 0.99];
    const result = runEncounterCheck(campaign, party, {}, () => seq.shift() ?? 0);
    assert.equal(result.outcome, "quiet");
    assert.equal(result.stranger, undefined);
    assert.equal(result.thread, undefined);
  });
});

describe("old saves", () => {
  test("a quest's kind is inferred from its progress track or villain", () => {
    const campaign = new Campaign({ name: "Old", quests: [threat("Box", { progress: { marked: 0, needed: 3 } }), threat("Bad", { villain: "X" }), threat("Plain")] });
    assert.deepEqual(campaign.quests.map(q => q.kind), ["mcguffin", "villain", undefined]);
  });
});

describe("story content", () => {
  test("aftermaths and encounter tables are complete and unique", async () => {
    const { readJson } = await import("./atomicWrite.js");
    type Row = { name: string; description: string; escalation: string[] };
    const { aftermath, villainWon } = readJson<{ aftermath: Row[]; villainWon: Row[] }>("lore/aftermath.json");
    assert.ok(villainWon.length >= 3, "villainWon");
    const all = [...aftermath, ...villainWon];
    assert.equal(new Set(all.map(a => a.name)).size, all.length);
    for (const a of all) {
      assert.equal(a.escalation.length, 4, a.name);
      assert.ok([a.description, ...a.escalation].every(t => t.trim().length > 20), a.name);
    }
    // A villain's victory names the villain who won.
    for (const a of villainWon) assert.ok(a.description.includes("{villain}"), a.name);
    const tables = readJson<Record<string, string[]>>("lore/encounter-tables.json");
    for (const [kind, entries] of Object.entries(tables)) {
      assert.ok(entries.length >= 12, kind);
      assert.equal(new Set(entries).size, entries.length, kind);
    }
  });
});

describe("heirs and successors", () => {
  test("a lieutenant heir whose statBlock names no SRD monster is met from the party's level instead of crashing", () => {
    const { campaign, arc } = afterAshkar(2);
    const heir = arc.npcs.find(n => n.name !== "Ashkar Vell")!;
    campaign.upsertNPC(heir.name, { statBlock: "cult boss (homebrew, see notes)" });
    for (const n of campaign.npcs) if (n.name !== heir.name) campaign.updateNPC(n.name, { lastSeen: "Slain." });
    const result = advanceThreats(campaign, [5], () => 0);
    assert.equal(result.kind === "new_threat" && result.source, "lieutenant");
    assert.deepEqual(campaign.quests.find(q => q.name === result.quest)!.levelRange, [5, 9]);
  });

  test("a villain arc leaves out lieutenants this campaign already saw fall", () => {
    const bbeg = findBBEG("Ashkar Vell");
    const [fallen, ...others] = bbeg.minions;
    const arc = villainArc(bbeg, [{ name: fallen, description: "", disposition: "hostile", lastSeen: "Slain by the party at the mill." }]);
    assert.ok(!arc.npcs.some(n => n.name === fallen));
    assert.deepEqual(arc.npcs.filter(n => n.name !== bbeg.name).map(n => n.name), others);
  });
});

describe("pacing: threats are spaced and capped per session", () => {
  test("levelled from 1 to 12 at once, no threat moves twice in a session or within the spacing", () => {
    const campaign = seeded("silence-from-karth-molun");
    campaign.addQuest(threat("Second Front", { levelRange: [1, 12] }));
    const rng = seededRng(7);
    const moves: { quest: string; check: number; session: number }[] = [];
    let session = 0;
    for (let check = 1; check <= 120; check++) {
      campaign.encounterClock = { ...(campaign.encounterClock ?? newClock()), checks: check };
      const result = advanceThreats(campaign, [12], rng);
      if (result?.kind === "escalation" || result?.kind === "climax") moves.push({ quest: result.quest, check, session });
      if (check % 6 === 0) {
        campaign.closeSession(`Session ${session}`);
        session++;
      }
    }
    assert.ok(moves.length >= 4, "threats still move");
    for (const name of new Set(moves.map(m => m.quest))) {
      const mine = moves.filter(m => m.quest === name);
      for (let i = 1; i < mine.length; i++) {
        assert.notEqual(mine[i].session, mine[i - 1].session, `${name} moved twice in session ${mine[i].session}`);
        assert.ok(mine[i].check - mine[i - 1].check > SPACING_LATE, `${name} moved within the spacing`);
      }
    }
  });

  test("with the spacing and cap off, a threat may move on consecutive checks (the simulation's switch)", () => {
    const campaign = new Campaign({ name: "No Brakes", quests: [threat("Fast")] });
    const off = { spacing: false, sessionCap: false };
    assert.equal(advanceThreats(campaign, [20], () => 0, {}, off)!.kind, "escalation");
    assert.equal(advanceThreats(campaign, [20], () => 0, {}, off)!.kind, "escalation");
    assert.equal(advanceThreats(campaign, [20], () => 0)!.kind, "gathering");
  });
});

describe("wanderers", () => {
  test("a seeded campaign's wandering fights stay within its wanderers", () => {
    const campaign = seeded("silence-from-karth-molun");
    const wanderers = campaign.wanderers!;
    assert.ok(wanderers.length > 0);
    const rng = seededRng(11);
    let fights = 0;
    for (let i = 0; i < 1000 && fights < 100; i++) {
      const check = runEncounterCheck(campaign, [5], {}, rng);
      if (check.outcome === "fight") {
        fights++;
        assert.ok(fitsWanderers({ name: check.encounter!.monster, type: check.encounter!.type }, wanderers), `${check.encounter!.monster} (${check.encounter!.type})`);
      }
    }
    assert.equal(fights, 100);
  });

  test("a location's wanderers win over the campaign's, a type wins over both, and an unknown location is refused", () => {
    const campaign = new Campaign({
      name: "Places", wanderers: ["beast"],
      locations: [{ name: "The Crypt", description: "Cold.", wanderers: ["undead"] }, { name: "Plain Field", description: "Open." }],
    });
    assert.deepEqual(wanderersFor(campaign, "the crypt"), ["undead"]);
    assert.deepEqual(wanderersFor(campaign, "Plain Field"), ["beast"]);
    assert.deepEqual(wanderersFor(campaign), ["beast"]);
    assert.throws(() => wanderersFor(campaign, "Nowhere"), /isn't in the campaign/);
    const rng = seededRng(3);
    for (let i = 0; i < 20; i++) {
      assert.equal(rollEncounter([3], { wanderers: ["undead"] }, rng).type, "undead");
      assert.equal(rollEncounter([3], { wanderers: ["undead"], type: "beast" }, rng).type, "beast");
    }
  });

  test("a pinned story creature joins the pool, and wanderers that fit no fight fall back to anything", () => {
    const rng = seededRng(5);
    const pinned = Array.from({ length: 30 }, () => rollEncounter([5], { wanderers: ["monster:Troll"] }, rng).monster);
    assert.ok(pinned.includes("Troll"));
    // A lone level-1 hero can't face any Tarrasque group: the roll still succeeds, from any type.
    assert.ok(rollEncounter([1], { wanderers: ["monster:Tarrasque"] }, rng).monster);
    assert.doesNotThrow(() => assertWanderers(["undead", "swarm of Tiny beasts", "monster:Troll"]));
    assert.throws(() => assertWanderers(["undeed", "monster:Trolll"]), /Unknown wanderers "undeed", "monster:Trolll"/);
  });

  test("an old save without wanderers rolls from any type", () => {
    const campaign = Campaign.fromJSON(JSON.parse(JSON.stringify({ name: "Old Save" })));
    assert.equal(campaign.wanderers, undefined);
    assert.equal(wanderersFor(campaign), undefined);
    const types = new Set(Array.from({ length: 60 }, (_, i) => rollEncounter([5], {}, seededRng(i)).type));
    assert.ok(types.size > 3);
  });
});

describe("lines and veils on encounter checks", () => {
  test("every check of a campaign with limits carries them as constraints; one without, none", () => {
    const campaign = seeded();
    assert.equal(runEncounterCheck(campaign, [5], {}, seededRng(1)).constraints, undefined);
    campaign.setStakes({ lines: ["spiders"], veils: ["no talking animals"] });
    for (let i = 0; i < 10; i++) assert.deepEqual(runEncounterCheck(campaign, [5], {}, seededRng(i)).constraints, campaign.linesAndVeils);
  });
});
