import "./testDataDir.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Campaign, campaignBrief, isDefeatedNPC, isFriendly } from "./campaign.js";
import { loadCampaignSeed } from "./campaignSeed.js";
import { addMcGuffinToCampaign, generateMcGuffin } from "./mcguffin.js";

function makeCampaign(): Campaign {
  return new Campaign({ name: "The Ember Hollow Saga" });
}

describe("constructor", () => {
  test("defaults currentSummary and the lists to empty", () => {
    const c = makeCampaign();
    assert.equal(c.currentSummary, "");
    assert.deepEqual(c.quests, []);
    assert.deepEqual(c.npcs, []);
    assert.deepEqual(c.locations, []);
    assert.deepEqual(c.log, []);
  });

  test("respects explicit initial values", () => {
    const c = new Campaign({
      name: "T",
      currentSummary: "The party arrives in town.",
      quests: [{ name: "Q1", status: "active", notes: "" }],
    });
    assert.equal(c.currentSummary, "The party arrives in town.");
    assert.equal(c.quests.length, 1);
  });

  test("throws for an empty name", () => {
    assert.throws(() => new Campaign({ name: "" }), /Campaign name can't be empty/);
  });

  test("throws for a whitespace-only name", () => {
    assert.throws(() => new Campaign({ name: "   " }), /Campaign name can't be empty/);
  });
});

describe("setSummary", () => {
  test("overwrites, rather than accumulates, the summary", () => {
    const c = makeCampaign();
    c.setSummary("First.");
    c.setSummary("Second.");
    assert.equal(c.currentSummary, "Second.");
  });
});

describe("addLogEntry", () => {
  test("appends an entry with its own timestamp", () => {
    const c = makeCampaign();
    const entry = c.addLogEntry("The party met Mira at the Rusty Anchor.");
    assert.equal(c.log.length, 1);
    assert.equal(c.log[0], entry);
    assert.equal(entry.text, "The party met Mira at the Rusty Anchor.");
    assert.ok(!Number.isNaN(Date.parse(entry.timestamp)));
  });
});

describe("quests", () => {
  test("addQuest adds a new quest", () => {
    const c = makeCampaign();
    c.addQuest({ name: "The Missing Shipment", status: "active", notes: "" });
    assert.equal(c.quests.length, 1);
  });

  test("addQuest treats empty escalationStages as none, so the quest stays updatable", () => {
    const c = makeCampaign();
    c.addQuest({ name: "Q", status: "active", notes: "", escalationStages: [], escalationStage: 1 });
    assert.equal(c.updateQuest("Q", { status: "completed" }).status, "completed");
    assert.equal(c.quests[0].escalationStages, undefined);
  });

  test("addQuest throws on a duplicate name", () => {
    const c = makeCampaign();
    c.addQuest({ name: "Q", status: "active", notes: "" });
    assert.throws(() => c.addQuest({ name: "Q", status: "active", notes: "" }));
  });

  test("updateQuest can update notes only, leaving status untouched", () => {
    const c = makeCampaign();
    c.addQuest({ name: "Q", status: "active", notes: "Old notes." });
    const updated = c.updateQuest("Q", { notes: "New notes." });
    assert.equal(updated.notes, "New notes.");
    assert.equal(updated.status, "active");
  });

  test("updateQuest can update status only, leaving notes untouched", () => {
    const c = makeCampaign();
    c.addQuest({ name: "Q", status: "active", notes: "Some notes." });
    const updated = c.updateQuest("Q", { status: "completed" });
    assert.equal(updated.status, "completed");
    assert.equal(updated.notes, "Some notes.");
    assert.equal(c.quests[0].status, "completed");
  });

  test("updateQuest throws for an unknown quest", () => {
    const c = makeCampaign();
    assert.throws(() => c.updateQuest("Nonexistent", { status: "completed" }));
  });

  test("updateQuest does not blank out fields explicitly passed as undefined", () => {
    const c = makeCampaign();
    c.addQuest({ name: "Q", status: "active", notes: "Original notes." });
    // Mirrors what a tool call's untouched optional Zod fields look like.
    const updated = c.updateQuest("Q", { status: "completed", notes: undefined });
    assert.equal(updated.status, "completed");
    assert.equal(updated.notes, "Original notes.");
  });

  test("updateQuest can advance escalationStage within range", () => {
    const c = makeCampaign();
    c.addQuest({
      name: "Q",
      status: "active",
      notes: "",
      escalationStages: ["First", "Second", "Third"],
      escalationStage: 1,
    });
    const updated = c.updateQuest("Q", { escalationStage: 2 });
    assert.equal(updated.escalationStage, 2);
  });

  test("updateQuest throws when escalationStage exceeds the quest's stage count", () => {
    const c = makeCampaign();
    c.addQuest({
      name: "Q",
      status: "active",
      notes: "",
      escalationStages: ["First", "Second"],
      escalationStage: 1,
    });
    assert.throws(() => c.updateQuest("Q", { escalationStage: 3 }), /out of range/);
  });

  test("updateQuest throws when escalationStage is set on a quest with no escalation stages", () => {
    const c = makeCampaign();
    c.addQuest({ name: "Q", status: "active", notes: "" });
    assert.throws(() => c.updateQuest("Q", { escalationStage: 1 }), /out of range/);
  });

  test("removeQuest removes an existing quest", () => {
    const c = makeCampaign();
    c.addQuest({ name: "Q", status: "active", notes: "" });
    c.removeQuest("Q");
    assert.equal(c.quests.length, 0);
  });

  test("removeQuest throws for an unknown quest", () => {
    const c = makeCampaign();
    assert.throws(() => c.removeQuest("Nonexistent"));
  });
});

describe("NPCs", () => {
  test("addNPC adds a new NPC", () => {
    const c = makeCampaign();
    c.addNPC({ name: "Mira", description: "Innkeeper", disposition: "Friendly" });
    assert.equal(c.npcs.length, 1);
  });

  test("addNPC throws on a duplicate name", () => {
    const c = makeCampaign();
    c.addNPC({ name: "Mira", description: "Innkeeper", disposition: "Friendly" });
    assert.throws(() =>
      c.addNPC({ name: "Mira", description: "Innkeeper", disposition: "Friendly" }),
    );
  });

  test("updateNPC merges updates and returns the NPC", () => {
    const c = makeCampaign();
    c.addNPC({ name: "Mira", description: "Innkeeper", disposition: "Friendly" });
    const updated = c.updateNPC("Mira", { disposition: "Wary of the party" });
    assert.equal(updated.disposition, "Wary of the party");
    assert.equal(updated.description, "Innkeeper");
  });

  test("updateNPC can set an NPC's shop stock, making them a vendor", () => {
    const c = makeCampaign();
    c.addNPC({ name: "Grix", description: "Peddler", disposition: "Neutral" });
    const updated = c.updateNPC("Grix", {
      shop: [{ itemName: "Potion of Healing", price: 50 }],
    });
    assert.deepEqual(updated.shop, [{ itemName: "Potion of Healing", price: 50 }]);
  });

  test("updateNPC throws for an unknown NPC", () => {
    const c = makeCampaign();
    assert.throws(() => c.updateNPC("Nobody", { disposition: "x" }));
  });

  test("updateNPC does not blank out fields explicitly passed as undefined", () => {
    const c = makeCampaign();
    c.addNPC({
      name: "Mira",
      description: "Innkeeper",
      disposition: "Friendly",
      lastSeen: "The Rusty Anchor",
    });
    // Mirrors what a tool call's untouched optional Zod fields look like.
    const updated = c.updateNPC("Mira", {
      disposition: "Wary",
      description: undefined,
      lastSeen: undefined,
    });
    assert.equal(updated.disposition, "Wary");
    assert.equal(updated.description, "Innkeeper");
    assert.equal(updated.lastSeen, "The Rusty Anchor");
  });

  test("removeNPC removes an existing NPC", () => {
    const c = makeCampaign();
    c.addNPC({ name: "Mira", description: "Innkeeper", disposition: "Friendly" });
    c.removeNPC("Mira");
    assert.equal(c.npcs.length, 0);
  });

  test("removeNPC throws for an unknown NPC", () => {
    const c = makeCampaign();
    assert.throws(() => c.removeNPC("Nobody"));
  });
});

describe("locations", () => {
  test("addLocation adds a new location", () => {
    const c = makeCampaign();
    c.addLocation({ name: "The Rusty Anchor", description: "A tavern" });
    assert.equal(c.locations.length, 1);
  });

  test("addLocation throws on a duplicate name", () => {
    const c = makeCampaign();
    c.addLocation({ name: "The Rusty Anchor", description: "A tavern" });
    assert.throws(() => c.addLocation({ name: "The Rusty Anchor", description: "A tavern" }));
  });

  test("updateLocation merges updates and returns the location", () => {
    const c = makeCampaign();
    c.addLocation({ name: "The Rusty Anchor", description: "A tavern" });
    const updated = c.updateLocation("The Rusty Anchor", { notes: "Burned down." });
    assert.equal(updated.notes, "Burned down.");
    assert.equal(updated.description, "A tavern");
  });

  test("updateLocation throws for an unknown location", () => {
    const c = makeCampaign();
    assert.throws(() => c.updateLocation("Nowhere", { notes: "x" }));
  });

  test("removeLocation removes an existing location", () => {
    const c = makeCampaign();
    c.addLocation({ name: "The Rusty Anchor", description: "A tavern" });
    c.removeLocation("The Rusty Anchor");
    assert.equal(c.locations.length, 0);
  });

  test("removeLocation throws for an unknown location", () => {
    const c = makeCampaign();
    assert.throws(() => c.removeLocation("Nowhere"));
  });
});

describe("trimLog", () => {
  function makeCampaignWithLog(entryCount: number): Campaign {
    const c = makeCampaign();
    for (let i = 0; i < entryCount; i++) {
      c.addLogEntry(`Entry ${i}`);
    }
    return c;
  }

  test("keeps only the most recent keepLastN entries", () => {
    const c = makeCampaignWithLog(5);
    c.trimLog(2);
    assert.deepEqual(
      c.log.map(e => e.text),
      ["Entry 3", "Entry 4"],
    );
  });

  test("returns the removed and remaining counts", () => {
    const c = makeCampaignWithLog(5);
    const result = c.trimLog(2);
    assert.deepEqual(result, { removed: 3, remaining: 2 });
  });

  test("keepLastN: 0 clears the whole log", () => {
    const c = makeCampaignWithLog(3);
    const result = c.trimLog(0);
    assert.deepEqual(c.log, []);
    assert.deepEqual(result, { removed: 3, remaining: 0 });
  });

  test("keepLastN greater than the log's length removes nothing", () => {
    const c = makeCampaignWithLog(2);
    const result = c.trimLog(10);
    assert.equal(c.log.length, 2);
    assert.deepEqual(result, { removed: 0, remaining: 2 });
  });

  test("throws for a negative keepLastN", () => {
    const c = makeCampaignWithLog(1);
    assert.throws(() => c.trimLog(-1), /keepLastN can't be negative, got -1/);
  });
});

describe("toJSON / fromJSON", () => {
  test("round-trips through JSON.stringify and JSON.parse", () => {
    const c = makeCampaign();
    c.setSummary("The party is investigating Ember Hollow.");
    c.addQuest({ name: "Silence in the Hollow", status: "active", notes: "" });
    c.addNPC({ name: "Mira", description: "Innkeeper", disposition: "Friendly", statBlock: "commoner" });
    c.addLocation({ name: "Ember Hollow", description: "A mining village" });
    c.addLogEntry("The party arrived in Ember Hollow.");
    c.addPartyMember("Kael");

    const restored = Campaign.fromJSON(JSON.parse(JSON.stringify(c)));

    assert.ok(restored instanceof Campaign);
    assert.deepEqual(restored.toJSON(), c.toJSON());
  });
});

describe("party", () => {
  test("defaults partyMembers to empty", () => {
    const c = makeCampaign();
    assert.deepEqual(c.partyMembers, []);
  });

  test("addPartyMember adds a name", () => {
    const c = makeCampaign();
    c.addPartyMember("Kael");
    assert.deepEqual(c.partyMembers, ["Kael"]);
  });

  test("addPartyMember throws for a name already in the party", () => {
    const c = makeCampaign();
    c.addPartyMember("Kael");
    assert.throws(() => c.addPartyMember("Kael"), /already in the party/);
  });

  test("removePartyMember removes an existing member", () => {
    const c = makeCampaign();
    c.addPartyMember("Kael");
    c.removePartyMember("Kael");
    assert.deepEqual(c.partyMembers, []);
  });

  test("removePartyMember throws for a name not in the party", () => {
    const c = makeCampaign();
    assert.throws(() => c.removePartyMember("Nobody"), /not in the party/);
  });

  test("party membership ignores case, like character file names", () => {
    const c = makeCampaign();
    c.addPartyMember("grog");
    assert.throws(() => c.addPartyMember("Grog"), /already in the party/);
    c.removePartyMember("Grog");
    assert.deepEqual(c.partyMembers, []);
  });

  test("hasPartyMember matches by slug", () => {
    const c = makeCampaign();
    c.addPartyMember("Grog");
    assert.equal(c.hasPartyMember("grog"), true);
    assert.equal(c.hasPartyMember("Kael"), false);
  });

  test("toJSON includes partyMembers", () => {
    const c = makeCampaign();
    c.addPartyMember("Kael");
    assert.deepEqual(c.toJSON().partyMembers, ["Kael"]);
  });
});

describe("session state: stakes, recap, secrets", () => {
  test("a save from before these fields existed still loads, with empty defaults", () => {
    const old = Campaign.fromJSON({ name: "Old Save", currentSummary: "s", quests: [], npcs: [], locations: [], log: [], partyMembers: [] });
    assert.equal(old.stakes, undefined);
    assert.deepEqual(old.secrets, []);
  });

  test("stakes, lines and veils, recap and secrets round-trip through JSON", () => {
    const campaign = new Campaign({ name: "Round Trip" });
    campaign.setStakes({ stakes: "Grim; death is on the table", lines: ["harm to children"] });
    campaign.setStakes({ veils: ["torture"] });
    campaign.closeSession("The party reached the cairn.", "At the cairn's door.");
    campaign.addSecret("The innkeeper is the cult's courier");
    const restored = Campaign.fromJSON(JSON.parse(JSON.stringify(campaign)));
    assert.equal(restored.stakes, "Grim; death is on the table");
    assert.deepEqual(restored.linesAndVeils, { lines: [], veils: [], lineTopics: ["harm-to-children"], veilTopics: ["torture"] });
    assert.equal(restored.lastSessionRecap, "The party reached the cairn.");
    assert.equal(restored.currentSummary, "At the cairn's door.");
    assert.match(restored.log.at(-1)!.text, /^Session recap: /);
    assert.deepEqual(restored.secrets, [{ text: "The innkeeper is the cult's courier", revealed: false }]);
  });

  test("closeSession merges continuity voiceNotes/relationships, updates sceneAnchor/openPromises, nudges chaos, and shows in campaignBrief", () => {
    const campaign = new Campaign({ name: "Continuity" });
    assert.equal("continuity" in campaignBrief(campaign, []), false);

    campaign.closeSession("Crossed the fen.", "Camping near the old lock.", {
      sceneAnchor: "Skiff hidden under east reeds; 2h to dusk",
      voiceNotes: { "Old Tam": "drops g's, taps pipe twice", "Sivka": "blunt, quotes silver prices first" },
      relationships: { "Kai <-> Milo": "cautious truce after the bridge" },
      openPromises: ["Return Tam's brass lantern", "Keep watch on the lock gate"],
      chaosDelta: 1,
    });
    assert.equal(campaign.chaos, 6);
    assert.deepEqual(campaign.continuity, {
      sceneAnchor: "Skiff hidden under east reeds; 2h to dusk",
      voiceNotes: { "Old Tam": "drops g's, taps pipe twice", "Sivka": "blunt, quotes silver prices first" },
      relationships: { "Kai <-> Milo": "cautious truce after the bridge" },
      openPromises: ["Return Tam's brass lantern", "Keep watch on the lock gate"],
    });

    // Second checkpoint merges maps case-insensitively, deletes empty-string keys, and replaces sceneAnchor/openPromises
    campaign.closeSession("Entered the lockhouse.", undefined, {
      sceneAnchor: "Inside the flooded lockhouse; lantern low",
      voiceNotes: { "old tam": "hoarse whisper now", "Sivka": "" },
      relationships: { "Lassie -> Kai": "quietly protective" },
      openPromises: ["Keep watch on the lock gate"],
      chaosDelta: -1,
    });
    assert.equal(campaign.chaos, 5);
    const restored = Campaign.fromJSON(JSON.parse(JSON.stringify(campaign)));
    assert.deepEqual(restored.continuity, {
      sceneAnchor: "Inside the flooded lockhouse; lantern low",
      voiceNotes: { "Old Tam": "hoarse whisper now" },
      relationships: { "Kai <-> Milo": "cautious truce after the bridge", "Lassie -> Kai": "quietly protective" },
      openPromises: ["Keep watch on the lock gate"],
    });
    assert.deepEqual(campaignBrief(restored, []).continuity, restored.continuity);

    // Clearing every continuity field removes the continuity key completely
    restored.closeSession("Wrapped up.", undefined, {
      sceneAnchor: "",
      voiceNotes: { "Old Tam": "" },
      relationships: { "Kai <-> Milo": "", "Lassie -> Kai": "" },
      openPromises: [],
    });
    assert.equal(restored.continuity, undefined);
    assert.equal("continuity" in campaignBrief(restored, []), false);
  });

  test("revealSecret fuzzy-matches unrevealed secrets and refuses unknown ones", () => {
    const campaign = new Campaign({ name: "Secrets" });
    campaign.addSecret("The innkeeper is the cult's courier");
    assert.equal(campaign.revealSecret("innkeeper").revealed, true);
    assert.throws(() => campaign.revealSecret("innkeeper"), /No unrevealed secret/);
  });

  test("revealSecret refuses text that several secrets contain, rather than guessing", () => {
    const campaign = new Campaign({ name: "Secrets" });
    campaign.addSecret("The duke funds the cult");
    campaign.addSecret("The duke secretly leads the cult");
    assert.throws(() => campaign.revealSecret("the duke"), /matches 2 unrevealed secrets/);
    assert.equal(campaign.secrets.some(s => s.revealed), false);
    assert.equal(campaign.revealSecret("secretly leads").text, "The duke secretly leads the cult");
  });
});

describe("campaignBrief", () => {
  test("keeps what a session needs and drops the bulk", () => {
    const campaign = new Campaign({ name: "Brief" });
    campaign.addQuest({ name: "Open", status: "active", notes: "n" });
    campaign.addQuest({ name: "Done", status: "completed", notes: "n" });
    campaign.addNPC({ name: "Mira", description: "A long description ".repeat(20), disposition: "wary", motive: "Pay off the guild" });
    campaign.addSecret("hidden");
    for (let i = 0; i < 12; i++) campaign.addLogEntry(`entry ${i}`);
    const brief = campaignBrief(campaign, ["roster"]);
    assert.deepEqual(brief.activeQuests.map(q => q.name), ["Open"]);
    assert.deepEqual(brief.npcs, [{ name: "Mira", disposition: "wary", motive: "Pay off the guild" }]);
    assert.deepEqual(brief.unrevealedSecrets, ["hidden"]);
    assert.equal(brief.recentLog.length, 5);
    assert.equal(brief.logTotalCount, 12);
    assert.equal(brief.stakes, null);
    assert.deepEqual(brief.partyRoster, ["roster"]);
  });

  test("leaves out defeated NPCs, clue lists and all but the first line of notes", () => {
    const campaign = new Campaign({ name: "Brief" });
    campaign.addQuest({ name: "Q", status: "active", notes: "First line.\n\nThe rest.", progress: { marked: 1, needed: 3 } });
    campaign.addNPC({ name: "Mira", description: "", disposition: "wary" });
    campaign.addNPC({ name: "Grash", description: "", disposition: "hostile", lastSeen: "Defeated in the party's last encounter." });
    campaign.addSecret("The duke is a vampire. Clues: a pale servant; no mirrors; a fresh grave.");
    const brief = campaignBrief(campaign, []);
    assert.deepEqual(brief.activeQuests, [{ name: "Q", progress: { marked: 1, needed: 3 }, notes: "First line." }]);
    assert.deepEqual(brief.npcs.map(n => n.name), ["Mira"]);
    assert.deepEqual(brief.unrevealedSecrets, ["The duke is a vampire."]);
  });

  test("a seeded campaign with two MacGuffins stays small", () => {
    let x = 7;
    const rng = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
    const campaign = new Campaign({ name: "Brief", ...loadCampaignSeed("blackthorns-secret") });
    for (const level of [3, 12]) addMcGuffinToCampaign(campaign, generateMcGuffin(level, {}, rng), rng);
    assert.equal(campaign.quests.length, 3);
    assert.ok(JSON.stringify(campaignBrief(campaign, [])).length < 8000);
  });
});

describe("findQuest", () => {
  test("matches exactly, then loosely, and names the quests when nothing matches", () => {
    const campaign = new Campaign({ name: "Find" });
    campaign.addQuest({ name: "The Shard of Stained Glass", status: "active", notes: "Full notes.\nMore." });
    assert.equal(campaign.findQuest("The Shard of Stained Glass").notes, "Full notes.\nMore.");
    assert.equal(campaign.findQuest("stained glass").name, "The Shard of Stained Glass");
    assert.throws(() => campaign.findQuest("dragon egg"), /No quest matches "dragon egg". Quests: "The Shard of Stained Glass"/);
  });
});

describe("chaos", () => {
  test("unset on an old save, round-trips once set, and shows in the brief", () => {
    const campaign = new Campaign({ name: "Chaos Test" });
    assert.equal(campaign.chaos, undefined);
    assert.equal(campaignBrief(campaign, []).chaos, 5);
    campaign.setChaos(7);
    assert.equal(Campaign.fromJSON(JSON.parse(JSON.stringify(campaign))).chaos, 7);
    assert.equal(campaignBrief(campaign, []).chaos, 7);
  });

  test("setChaos rejects anything but a whole number 1-9; a hand-edited save is clamped", () => {
    const campaign = new Campaign({ name: "Chaos Test" });
    for (const bad of [0, 10, 2.5]) assert.throws(() => campaign.setChaos(bad), /1 to 9/);
    assert.equal(new Campaign({ name: "Chaos Test", chaos: 42 }).chaos, 9);
  });
});

describe("upsert_quest/upsert_npc/upsert_location", () => {
  test("a quest is created with notes, then updated field by field, milestone and stage included", () => {
    const c = new Campaign({ name: "Upserts" });
    assert.throws(() => c.upsertQuest("Find the Bell", { status: "completed" }), /not found.*needs notes/);
    assert.equal(c.quests.length, 0);
    const made = c.upsertQuest("Find the Bell", { notes: "It rang once.", escalationStages: ["a", "b", "c"], escalationStage: 2 });
    assert.deepEqual(made, { created: true, quest: { name: "Find the Bell", status: "active", notes: "It rang once.", escalationStages: ["a", "b", "c"], escalationStage: 2 } });
    assert.throws(() => c.upsertQuest("Find the Bel", { status: "failed" }), /did you mean "Find the Bell"/);
    assert.deepEqual(c.upsertQuest("Find the Bell", { escalationStage: 3 }).quest.notes, "It rang once.");
    assert.throws(() => c.upsertQuest("Find the Bell", { escalationStages: ["x"] }), /when "Find the Bell" is created/);
    assert.throws(() => c.upsertQuest("Find the Bell", { milestone: true }), /no progress track/);
    c.quests[0].progress = { marked: 0, needed: 1 };
    assert.throws(() => c.upsertQuest("Find the Bell", { status: "completed" }), /milestones marked/);
    assert.equal(c.upsertQuest("Find the Bell", { milestone: true, status: "completed" }).quest.status, "completed");
  });

  test("a new quest with an out-of-range stage isn't left half-made", () => {
    const c = new Campaign({ name: "Upserts" });
    assert.throws(() => c.upsertQuest("Q", { notes: "n", escalationStages: ["a"], escalationStage: 4 }), /out of range/);
    assert.equal(c.quests.length, 0);
  });

  test("an NPC needs description and disposition to be created; updates keep untouched fields", () => {
    const c = new Campaign({ name: "Upserts" });
    assert.throws(() => c.upsertNPC("Tam", { description: "A ferryman" }), /needs description and disposition/);
    assert.equal(c.upsertNPC("Tam", { description: "A ferryman", disposition: "wary", motive: undefined }).created, true);
    assert.deepEqual(c.npcs[0], { name: "Tam", description: "A ferryman", disposition: "wary" });
    const shop = [{ itemName: "Rope", price: 1 }];
    assert.deepEqual(c.upsertNPC("Tam", { shop, disposition: undefined }), { created: false, npc: { name: "Tam", description: "A ferryman", disposition: "wary", shop } });
  });

  test("a location needs a description to be created", () => {
    const c = new Campaign({ name: "Upserts" });
    assert.throws(() => c.upsertLocation("The Ford", { notes: "cold" }), /needs a description/);
    c.upsertLocation("The Ford", { description: "Shallow water" });
    assert.deepEqual(c.upsertLocation("The Ford", { notes: "cold" }), { created: false, location: { name: "The Ford", description: "Shallow water", notes: "cold" } });
  });

  test("upserts and removes find a record whatever its case and spacing, keeping the first-written name", () => {
    const c = new Campaign({ name: "Upserts" });
    c.upsertNPC("Grash Ironjaw", { description: "A warlord", disposition: "hostile" });
    assert.deepEqual(c.upsertNPC(" grash  ironjaw", { disposition: "wounded" }).created, false);
    assert.deepEqual(c.npcs, [{ name: "Grash Ironjaw", description: "A warlord", disposition: "wounded" }]);
    c.upsertQuest("Supply Lines", { notes: "Cut them" });
    assert.equal(c.upsertQuest("supply lines", { notes: "Cut" }).quest.name, "Supply Lines");
    c.upsertLocation("The Ford", { description: "Shallow water" });
    assert.equal(c.upsertLocation("THE FORD", { notes: "cold" }).location.name, "The Ford");
    c.removeNPC("GRASH IRONJAW");
    c.removeQuest("supply  lines");
    c.removeLocation("the ford");
    assert.deepEqual([c.npcs, c.quests, c.locations], [[], [], []]);
  });
});

describe("isDefeatedNPC / isFriendly", () => {
  const npc = (disposition: string, description = "", lastSeen?: string) => ({ name: "N", description, disposition, ...(lastSeen ? { lastSeen } : {}) });

  test("a death in lastSeen or leading the disposition counts; backstory in the description doesn't", () => {
    assert.ok(isDefeatedNPC(npc("hostile", "", "Defeated in the party's last encounter.")));
    assert.ok(isDefeatedNPC(npc("Slain by the party")));
    assert.ok(!isDefeatedNPC(npc("hostile", "Chose to serve the plague rather than be killed by it.")));
    assert.ok(!isDefeatedNPC(npc("Hungry; it spreads from a dead patch of ground")));
  });

  test("only a disposition that leads with a friendly word is friendly", () => {
    assert.ok(isFriendly("Friendly, if wary of strangers"));
    assert.ok(!isFriendly("Guarded and suspicious of new faces, loyal to regulars"));
    assert.ok(!isFriendly("No friend of the crown"));
    assert.ok(!isFriendly("Gruff; respects a hard bargain over a friendly one"));
  });
});

describe("the brief's NPCs and quest links", () => {
  test("at most 12 living NPCs, quest-tied first then newest, with the rest counted; partOf shown", () => {
    const npcs = Array.from({ length: 16 }, (_, i) => ({ name: `Villager ${i}`, description: "d", disposition: "wary" }));
    npcs.push({ name: "Old Dead", description: "d", disposition: "slain" });
    const campaign = new Campaign({
      name: "Crowded",
      npcs,
      quests: [
        { name: "Main", status: "active", notes: "Villager 2 knows the way." },
        { name: "Side", status: "active", notes: "n", partOf: "Main" },
      ],
    });
    const brief = campaignBrief(campaign, []);
    assert.equal(brief.npcs.length, 12);
    assert.equal(brief.npcs[0].name, "Villager 2");
    assert.equal(brief.npcs[1].name, "Villager 15");
    assert.equal(brief.npcsOmitted, 4);
    assert.ok(!brief.npcs.some(n => n.name === "Old Dead"));
    assert.equal(brief.activeQuests.find(q => q.name === "Side")!.partOf, "Main");
    assert.equal(campaignBrief(new Campaign({ name: "Few", npcs: npcs.slice(0, 3) }), []).npcsOmitted, undefined);
  });

  test("unintroduced NPCs carry nameKnown: false and alias in campaignBrief until introduced", () => {
    const campaign = new Campaign({ name: "Introductions" });
    campaign.upsertNPC("Bess Bramstead", {
      description: "Young woman with a birch broom",
      disposition: "wary",
      nameKnown: false,
      alias: "Young woman with a birch broom",
    });

    const before = campaignBrief(campaign, []);
    assert.equal(before.npcs[0].name, "Bess Bramstead");
    assert.equal(before.npcs[0].nameKnown, false);
    assert.equal(before.npcs[0].alias, "Young woman with a birch broom");

    campaign.upsertNPC("Bess Bramstead", { nameKnown: true });
    const after = campaignBrief(campaign, []);
    assert.equal(after.npcs[0].name, "Bess Bramstead");
    assert.equal("nameKnown" in after.npcs[0], false);
    assert.equal("alias" in after.npcs[0], false);
  });
});

describe("worldClock and setting", () => {
  test("setting and Harptos worldClock round-trip through JSON and appear in campaignBrief", () => {
    const campaign = new Campaign({ name: "Sword Coast" });
    assert.equal(campaign.setting, undefined);
    assert.equal(campaign.worldClock, undefined);
    assert.throws(() => campaign.advanceWorldClock({ hours: 1 }), /Initialize it with set_time/);

    campaign.setSetting("Forgotten Realms — Sword Coast");
    campaign.setWorldClock({ year: 1492, month: "Marpenoth", day: 14, hour: 19, weather: "Harbor mist" });

    const roundTripped = Campaign.fromJSON(JSON.parse(JSON.stringify(campaign)));
    assert.equal(roundTripped.setting, "Forgotten Realms — Sword Coast");
    const brief = campaignBrief(roundTripped, []);
    assert.equal(brief.setting, "Forgotten Realms — Sword Coast");
    assert.equal(brief.worldClock?.month, "Marpenoth");
    assert.equal(brief.worldClock?.day, 14);
    assert.equal(brief.worldClock?.season, "Autumn");
    assert.equal(brief.worldClock?.weather, "Harbor mist");

    const adv = roundTripped.advanceWorldClock({ hours: 6 });
    assert.equal(adv.view.day, 15);
    assert.equal(adv.view.hour, 1);

    roundTripped.setSetting("");
    assert.equal(roundTripped.setting, undefined);
  });
});
