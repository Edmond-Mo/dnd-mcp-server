import "./testDataDir.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { readJson } from "./atomicWrite.js";
import { Campaign } from "./campaign.js";
import { randomCampaignSeeds, seedPicks } from "./campaignSeed.js";
import { mcguffinTables } from "./mcguffin.js";
import { dataDir } from "./paths.js";
import { loadRecentPicks, rememberPicks, saveRecentPicks, section, withSection } from "./recentPicks.js";
import { encounterCheckPicks, runEncounterCheck } from "./threats.js";

const hazards: { text: string; mood: string }[] = readJson(path.join(import.meta.dirname, "../lore/encounter-tables.json")).hazards;
// d20 1 (no fight), d8 3 (hazard), then the hazard pick.
const hazardRolls = (pick = 0) => { const seq = [0, 2.5 / 8, pick]; return () => seq.shift() ?? 0; };
const reset = () => { for (const f of ["recent-picks.json", "mcguffin-history.json"]) fs.rmSync(path.join(dataDir, f), { force: true }); };

describe("recentPicks", () => {
  test("the old MacGuffin history moves into the store once, under mcguffin.", () => {
    reset();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "mcguffin-history.json"), JSON.stringify({ forms: ["a locket"], places: ["a well"] }));
    assert.deepEqual(section(loadRecentPicks(), "mcguffin"), { forms: ["a locket"], places: ["a well"] });
    assert.ok(fs.existsSync(path.join(dataDir, "recent-picks.json")));
    // Once migrated, the new file wins: later MacGuffin picks aren't overwritten by the old history.
    saveRecentPicks(withSection(loadRecentPicks(), "mcguffin", { forms: ["a crown"] }));
    assert.deepEqual(loadRecentPicks()["mcguffin.forms"], ["a crown"]);
  });

  test("each table keeps only its last few picks, and a repeat moves to the end", () => {
    reset();
    rememberPicks(["a", "b", "c", "a"].map(value => ({ table: "t", value, keep: 2 })));
    assert.deepEqual(loadRecentPicks().t, ["c", "a"]);
  });

  test("two campaigns don't get the same first hazard while fresh ones remain", () => {
    reset();
    const first = runEncounterCheck(new Campaign({ name: "One" }), [3], { recent: loadRecentPicks() }, hazardRolls());
    assert.equal(first.outcome, "hazard");
    rememberPicks(encounterCheckPicks(first));
    const second = runEncounterCheck(new Campaign({ name: "Two" }), [3], { recent: loadRecentPicks() }, hazardRolls());
    assert.equal(second.outcome, "hazard");
    assert.notEqual(second.prompt, first.prompt);
    // Without the store, the same rolls give the same hazard.
    assert.equal(runEncounterCheck(new Campaign({ name: "Three" }), [3], {}, hazardRolls()).prompt, first.prompt);
  });

  test("hazards come in the campaign tone's moods", () => {
    const moods = mcguffinTables().moodsByTone.whimsical;
    for (let i = 0; i < 20; i++) {
      const check = runEncounterCheck(new Campaign({ name: "Light", tone: "whimsical" }), [3], {}, hazardRolls(i / 20));
      assert.ok(moods.includes(hazards.find(h => h.text === check.prompt)!.mood), check.prompt);
    }
  });

  test("recently offered seeds are skipped while enough others remain", () => {
    const offered = randomCampaignSeeds(5, () => 0).map(s => s.id);
    const next = randomCampaignSeeds(5, () => 0, offered).map(s => s.id);
    assert.ok(next.every(id => !offered.includes(id)));
    // start_campaign's seedId is as typed: the real id is what's remembered.
    assert.deepEqual(seedPicks(["Blackthorns-Secret"]).map(p => [p.table, p.value]), [["seeds", "blackthorns-secret"]]);
    const all = randomCampaignSeeds(1000).map(s => s.id);
    assert.equal(randomCampaignSeeds(5, Math.random, all).length, 5, "with every seed recent, any seed is fine");
  });
});
