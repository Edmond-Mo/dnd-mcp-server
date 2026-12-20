/**
 * Covers the campaign-tool handler logic added/changed in index.ts for multi-campaign support
 * (start_campaign's per-name collision check, delete_campaign, list_campaigns,
 * switch_campaign), via the real campaignStore functions those handlers call.
 */
import "./testDataDir.js"
import { dataDir } from "./paths.js";
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import {
  existsNamed,
  deleteNamed,
  list,
  getActiveName,
  isActive,
  startCampaign as realStartCampaign,
  switchCampaign,
} from "./campaignStore.js";
import { findSeed, seedComplications, seedVillains } from "./campaignSeed.js";
import { mcguffinTables } from "./mcguffin.js";

const campaignsDir = path.join(dataDir, "campaigns");
const activePointerFile = path.join(dataDir, "active-campaign.json");
const legacyCampaignFile = path.join(dataDir, "campaign.json");

const createdNames: string[] = [];

afterEach(() => {
  for (const name of createdNames) {
    if (existsNamed(name)) {
      deleteNamed(name);
    }
  }
  createdNames.length = 0;
  fs.rmSync(activePointerFile, { force: true });
});

// Records each name so afterEach can delete it, then calls the real start_campaign logic.
function startCampaign(...args: Parameters<typeof realStartCampaign>) {
  createdNames.push(args[0]);
  return realStartCampaign(...args);
}

const deleteCampaign = deleteNamed;
const listCampaigns = () => list().campaigns;

describe("start_campaign bbegOverride guard", () => {
  test("bbegOverride without seedId throws and saves nothing", () => {
    assert.throws(() => startCampaign("Override No Seed", undefined, "Ashkar Vell"), /requires seedId/);
    assert.equal(existsNamed("Override No Seed"), false);
  });

  test("a seeded start actually carries the seed's quests", () => {
    const { campaign } = startCampaign("Seeded Content", "blackthorns-secret");
    assert.ok(campaign.quests.length > 0);
  });
});

describe("start_campaign name-scoped collision check", () => {
  test("starting a second campaign with a different name succeeds while the first is still saved", () => {
    startCampaign("First Campaign");
    startCampaign("Second Campaign");

    assert.equal(existsNamed("First Campaign"), true);
    assert.equal(getActiveName(), "Second Campaign");
  });

  test("starting a campaign whose name collides with an existing saved campaign throws", () => {
    startCampaign("Taken Name");

    assert.throws(() => startCampaign("Taken Name"), /already exists/);
  });
});

describe("start_campaign rolled seed", () => {
  // A fixed rng so the roll is repeatable.
  const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const raw = findSeed("crown-of-eternity");

  test("a seeded start rolls a fitting villain, keeps the setting secrets and puts the complications in the log and notes", () => {
    let i = 0, result;
    // Find a seed value that lands off the default, so the test covers a swapped villain.
    do result = startCampaign(`Rolled ${i}`, "crown-of-eternity", undefined, seeded(i++));
    while (result.bbeg === raw.bbeg && i < 50);
    const { campaign, bbeg, complications, picks } = result;
    assert.notEqual(bbeg, raw.bbeg);
    assert.ok(seedVillains("crown-of-eternity").some(b => b.name === bbeg));
    assert.ok(campaign.npcs.some(n => n.name === bbeg));
    for (const s of raw.settingSecrets) assert.ok(campaign.secrets.some(c => c.text.startsWith(s.text)), s.text);
    assert.ok(complications!.length >= 1 && complications!.length <= 2);
    for (const c of complications!) {
      assert.ok(campaign.log[0].text.includes(`Complications: `) && campaign.log[0].text.includes(c.text), c.name);
      assert.ok(campaign.quests[0].notes.includes(c.text), c.name);
    }
    assert.deepEqual(picks.map(p => p.table).filter(t => !t.startsWith("mcguffin.")), ["villains", ...complications!.map(() => "complications"), "pcHooks", "openings"]);
  });

  test("recent villains and complications are skipped while others fit", () => {
    const pool = seedVillains("crown-of-eternity").map(b => b.name);
    const fresh = seedComplications().find(c => mcguffinTables().moodsByTone.mystery.includes(c.mood))!.name;
    const recent = { villains: pool.slice(1), complications: seedComplications().map(c => c.name).filter(n => n !== fresh) };
    for (let i = 0; i < 5; i++) {
      const { bbeg, complications } = startCampaign(`Recent ${i}`, "crown-of-eternity", undefined, seeded(i), recent);
      assert.equal(bbeg, pool[0]);
      assert.deepEqual(complications!.map(c => c.name), [fresh]);
    }
  });

  test("bbegOverride names any villain, off-tone included, with no warning field", () => {
    const result = startCampaign("Off Tone", "blackthorns-secret", "Ashkar Vell");
    assert.equal(result.bbeg, "Ashkar Vell");
    assert.equal("toneMismatch" in result, false);
  });

  test("a blank start rolls nothing", () => {
    const { bbeg, picks } = startCampaign("Blank Start");
    assert.equal(bbeg, undefined);
    assert.deepEqual(picks, []);
  });
});

describe("delete_campaign", () => {
  test("deleting the active campaign by name clears the pointer", () => {
    startCampaign("Active Campaign");

    deleteCampaign("Active Campaign");

    assert.equal(existsNamed("Active Campaign"), false);
    assert.equal(getActiveName(), null);
  });

  test("deleting an explicit, non-active campaign name leaves the active pointer untouched", () => {
    startCampaign("Stays Active");
    startCampaign("Explicitly Deleted");
    switchCampaign("Stays Active");

    deleteCampaign("Explicitly Deleted");

    assert.equal(getActiveName(), "Stays Active");
    assert.equal(existsNamed("Explicitly Deleted"), false);
  });

  test("isActive (delete_campaign's encounter-guard gate) is true only for the active campaign", () => {
    startCampaign("Inactive One");
    startCampaign("Active One");

    assert.equal(isActive("active one"), true);
    assert.equal(isActive("Inactive One"), false);
  });

  test("deleting a name that doesn't exist throws", () => {
    assert.throws(() => deleteCampaign("Never Existed"), /No campaign named/);
  });
});

describe("list_campaigns", () => {
  test("lists every saved campaign, correctly marking the active one", () => {
    startCampaign("Not Active");
    startCampaign("Is Active");

    const campaigns = listCampaigns();

    assert.equal(campaigns.find(c => c.name === "Is Active")?.active, true);
    assert.equal(campaigns.find(c => c.name === "Not Active")?.active, false);
  });

  test("returns an empty list when nothing is saved", () => {
    assert.deepEqual(listCampaigns(), []);
  });
});

describe("switch_campaign", () => {
  test("switching to an existing, non-active name changes what a subsequent load returns", () => {
    startCampaign("Was Active");
    startCampaign("Will Be Active");

    switchCampaign("Was Active");

    assert.equal(getActiveName(), "Was Active");
  });

  test("switching to a nonexistent name throws and leaves the active pointer unchanged", () => {
    startCampaign("Untouched Active");

    assert.throws(() => switchCampaign("Nonexistent"), /No campaign named/);
    assert.equal(getActiveName(), "Untouched Active");
  });
});
