import "./testDataDir.js"
import { dataDir } from "./paths.js";
import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { Campaign } from "./campaign.js";
import {
  slugify,
  save,
  load,
  exists,
  existsNamed,
  loadNamed,
  deleteNamed,
  campaignEncounterFile,
  list,
  getActiveName,
  setActive,
  forgetActive,
} from "./campaignStore.js";

const campaignsDir = path.join(dataDir, "campaigns");
const activePointerFile = path.join(dataDir, "active-campaign.json");
const legacyCampaignFile = path.join(dataDir, "campaign.json");

// testDataDir gives this file its own empty data folder, so list()'s "every saved campaign"
// assertions start from nothing.
const createdNames: string[] = [];

afterEach(() => {
  for (const name of createdNames) {
    fs.rmSync(path.join(campaignsDir, `${slugify(name)}.json`), { force: true });
  }
  createdNames.length = 0;
  fs.rmSync(activePointerFile, { force: true });
  forgetActive();
  fs.rmSync(legacyCampaignFile, { force: true });
});

function makeCampaign(name: string): Campaign {
  createdNames.push(name);
  return new Campaign({ name });
}

describe("save / load / exists (active campaign)", () => {
  test("round-trips a campaign through disk and makes it active", () => {
    const campaign = makeCampaign("The Ember Hollow Saga");
    campaign.setSummary("The party arrives in Ember Hollow.");
    campaign.addNPC({ name: "Mira", description: "Innkeeper", disposition: "Friendly" });
    save(campaign);

    const restored = load();
    assert.ok(restored instanceof Campaign);
    assert.deepEqual(restored.toJSON(), campaign.toJSON());
    assert.equal(getActiveName(), "The Ember Hollow Saga");
  });

  test("a stale copy can't overwrite another session's write; the fresh copy saves twice in a row", () => {
    save(makeCampaign("Two Sessions"));
    const mine = load();
    const theirs = load();
    theirs.addLogEntry("their entry");
    save(theirs);
    mine.addLogEntry("my entry");
    assert.throws(() => save(mine), /changed on disk/);
    assert.ok(load().log.some(e => e.text === "their entry"), "their write survives");
    theirs.addLogEntry("again");
    save(theirs);
  });

  test("load throws when no active campaign", () => {
    assert.throws(() => load(), /No active campaign/);
  });

  test("exists is false before any save and no active pointer, true after saving", () => {
    assert.equal(exists(), false);
    save(makeCampaign("T"));
    assert.equal(exists(), true);
  });

  test("saving a second, differently-named campaign makes it active without deleting the first", () => {
    save(makeCampaign("First"));
    save(makeCampaign("Second"));

    assert.equal(load().name, "Second");
    assert.equal(existsNamed("First"), true);
    assert.equal(loadNamed("First").name, "First");
  });
});

describe("named access", () => {
  test("existsNamed/loadNamed work for a non-active saved campaign", () => {
    save(makeCampaign("Active One"));
    save(makeCampaign("Other One"));

    assert.equal(existsNamed("Other One"), true);
    assert.equal(loadNamed("Other One").name, "Other One");
  });

  test("loadNamed throws for a campaign that was never saved", () => {
    assert.throws(() => loadNamed("Nobody Saved This"), /No campaign named/);
  });

  test("two campaigns whose names collide only after slugification resolve to the same file, like characterStore.ts", () => {
    save(makeCampaign("Grog"));
    save(makeCampaign("GROG"));

    assert.equal(loadNamed("Grog").name, "GROG");
  });
});

describe("list", () => {
  test("returns every saved campaign's name and summary, including non-active ones", () => {
    const first = makeCampaign("First Listed");
    first.setSummary("Summary one.");
    save(first);
    const second = makeCampaign("Second Listed");
    second.setSummary("Summary two.");
    save(second);

    const names = list().campaigns.map(c => c.name).sort();
    assert.deepEqual(names, ["First Listed", "Second Listed"]);
    assert.equal(list().campaigns.find(c => c.name === "First Listed")?.currentSummary, "Summary one.");
  });

  test("returns an empty list when nothing is saved", () => {
    assert.deepEqual(list(), { campaigns: [], skipped: [] });
  });
});

describe("setActive / switching", () => {
  test("setActive followed by zero-arg load returns the newly-active campaign", () => {
    save(makeCampaign("Was Active"));
    save(makeCampaign("Now Active"));
    assert.equal(load().name, "Now Active");

    setActive("Was Active");

    assert.equal(load().name, "Was Active");
    assert.equal(getActiveName(), "Was Active");
  });

  test("save with activate false writes the campaign but keeps the active one (a stakes form answered after switch_campaign)", () => {
    const old = makeCampaign("Old Saga");
    save(old);
    save(makeCampaign("New Saga"));
    old.setSummary("Answered late.");
    save(old, false);

    assert.equal(getActiveName(), "New Saga");
    assert.equal(loadNamed("Old Saga").currentSummary, "Answered late.");
  });
});

describe("deleteNamed", () => {
  test("deleting the active campaign by a differently-cased name still clears the active pointer", () => {
    save(makeCampaign("Doomed Saga"));

    deleteNamed("DOOMED SAGA");

    assert.equal(getActiveName(), null);
  });

  test("deleting the active campaign clears the active pointer", () => {
    save(makeCampaign("Doomed"));
    assert.equal(exists(), true);

    deleteNamed("Doomed");

    assert.equal(exists(), false);
    assert.equal(getActiveName(), null);
  });

  test("deleting a non-active saved campaign leaves the active pointer untouched", () => {
    save(makeCampaign("Stays Active"));
    save(makeCampaign("Gets Deleted"));
    setActive("Stays Active");

    deleteNamed("Gets Deleted");

    assert.equal(getActiveName(), "Stays Active");
    assert.equal(existsNamed("Gets Deleted"), false);
  });

  test("deleting the active campaign keeps a pointer another session moved to a different campaign", () => {
    save(makeCampaign("Beta"));
    save(makeCampaign("Alpha"));
    fs.writeFileSync(activePointerFile, JSON.stringify({ name: "Beta" })); // another session switched

    deleteNamed("Alpha");

    assert.equal(getActiveName(), null);
    forgetActive(); // a newly started process takes the pointer file
    assert.equal(getActiveName(), "Beta");
  });

  test("deleting the active campaign removes a pointer that still names it", () => {
    save(makeCampaign("Alpha"));

    deleteNamed("alpha");

    assert.equal(fs.existsSync(activePointerFile), false);
  });

  test("throws for a campaign that was never saved", () => {
    assert.throws(() => deleteNamed("Never Existed"), /No campaign named/);
  });

  test("deleting a campaign deletes its saved fight, so a new campaign of the same name starts without it", () => {
    save(makeCampaign("Fight Left Behind"));
    const fight = campaignEncounterFile("Fight Left Behind");
    fs.mkdirSync(path.dirname(fight), { recursive: true });
    fs.writeFileSync(fight, "{}");
    deleteNamed("Fight Left Behind");
    assert.equal(fs.existsSync(fight), false);
  });
});

describe("legacy data/campaign.json migration", () => {
  function writeLegacyCampaign(name: string): void {
    fs.mkdirSync(dataDir, { recursive: true });
    const campaign = new Campaign({ name });
    createdNames.push(name);
    fs.writeFileSync(legacyCampaignFile, JSON.stringify(campaign, null, 2));
  }

  test("load migrates a legacy campaign.json into the per-name store and sets it active", () => {
    writeLegacyCampaign("Legacy Saga");

    const loaded = load();

    assert.equal(loaded.name, "Legacy Saga");
    assert.equal(getActiveName(), "Legacy Saga");
    assert.equal(existsNamed("Legacy Saga"), true);
    assert.equal(fs.existsSync(legacyCampaignFile), false);
  });

  test("a second load call after migration does not re-migrate or duplicate", () => {
    writeLegacyCampaign("Legacy Saga Two");
    load();
    assert.equal(fs.existsSync(legacyCampaignFile), false);

    const loadedAgain = load();

    assert.equal(loadedAgain.name, "Legacy Saga Two");
  });

  test("exists() also triggers migration when no active pointer is set", () => {
    writeLegacyCampaign("Legacy Via Exists");

    assert.equal(exists(), true);
    assert.equal(getActiveName(), "Legacy Via Exists");
  });

  test("no migration attempted when there's no legacy file", () => {
    assert.throws(() => load(), /No active campaign/);
    assert.equal(fs.existsSync(legacyCampaignFile), false);
  });

  test("existsNamed() also triggers migration, not just load()/exists()", () => {
    writeLegacyCampaign("Legacy Via ExistsNamed");

    assert.equal(existsNamed("Legacy Via ExistsNamed"), true);
    assert.equal(fs.existsSync(legacyCampaignFile), false);
    assert.equal(getActiveName(), "Legacy Via ExistsNamed");
  });

  test("list() also triggers migration, so a caller can't see 'no campaigns' while an unmigrated legacy file exists", () => {
    writeLegacyCampaign("Legacy Via List");

    const names = list().campaigns.map(c => c.name);

    assert.ok(names.includes("Legacy Via List"));
    assert.equal(fs.existsSync(legacyCampaignFile), false);
  });

  test("getActiveName() also triggers migration", () => {
    writeLegacyCampaign("Legacy Via GetActiveName");

    assert.equal(getActiveName(), "Legacy Via GetActiveName");
    assert.equal(fs.existsSync(legacyCampaignFile), false);
  });

  test("migration does not overwrite an already-saved campaign with a colliding name, and throws instead", () => {
    const saved = makeCampaign("Legacy Collision");
    saved.setSummary("A different campaign that happens to share the name.");
    save(saved);
    writeLegacyCampaign("Legacy Collision");

    assert.throws(() => load(), /conflicts with an already-saved campaign/);
    // The legacy file is preserved, not silently deleted, when migration refuses to proceed.
    assert.equal(fs.existsSync(legacyCampaignFile), true);
  });

  test("a migration that crashed before removing the legacy file finishes instead of reporting a conflict", () => {
    writeLegacyCampaign("Legacy Half Migrated");
    // The state a crash between the per-name write and the legacy remove leaves behind.
    fs.mkdirSync(campaignsDir, { recursive: true });
    fs.copyFileSync(legacyCampaignFile, path.join(campaignsDir, `${slugify("Legacy Half Migrated")}.json`));

    assert.equal(load().name, "Legacy Half Migrated");
    assert.equal(fs.existsSync(legacyCampaignFile), false);
    assert.equal(getActiveName(), "Legacy Half Migrated");
  });

  test("a corrupt legacy campaign.json throws a diagnosable error naming the file, not a raw SyntaxError", () => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(legacyCampaignFile, "{not valid json");

    assert.throws(() => load(), /Failed to parse.*campaign\.json.*corrupted/);
  });
});

describe("corrupt on-disk state produces diagnosable errors", () => {
  test("a corrupt active-campaign.json throws naming the file, not a raw SyntaxError", () => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(activePointerFile, "{not valid json");

    assert.throws(() => getActiveName(), /Failed to parse.*active-campaign\.json.*corrupted/);
  });

  test("another process switching campaigns doesn't change this process's active campaign", () => {
    for (const name of ["Mine", "Theirs"]) {
      createdNames.push(name);
      save(new Campaign({ name }));
    }
    setActive("Mine");
    // Another server process sharing data/ switches campaigns: it rewrites the pointer file.
    fs.writeFileSync(activePointerFile, JSON.stringify({ name: "Theirs" }));

    assert.equal(load().name, "Mine");
    forgetActive(); // a newly started process takes the pointer file
    assert.equal(load().name, "Theirs");
  });

  test("a corrupt per-campaign file is listed in skipped, naming the file, without hiding the others", () => {
    save(makeCampaign("Corruptible"));
    save(makeCampaign("Still Readable"));
    fs.writeFileSync(path.join(campaignsDir, "corruptible.json"), "{not valid json");

    const { campaigns, skipped } = list();
    assert.deepEqual(campaigns.map(c => c.name), ["Still Readable"]);
    assert.equal(skipped.length, 1);
    assert.match(skipped[0], /Failed to parse.*corruptible\.json.*corrupted/);
  });
});
