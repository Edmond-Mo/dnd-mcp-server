/**
 * Covers the NPC-fate-bridging step index.ts's end_encounter handler implements: any campaign NPC
 * whose combatant dropped to 0 hp gets a baseline `lastSeen` note. Uses the real
 * markDefeatedNPCs/endEncounterLogText from encounterService.ts, purely in-memory.
 */
import "./testDataDir.js"
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Campaign } from "./campaign.js";
import { Encounter } from "./encounter.js";
import { endEncounterLogText as composeEndEncounterLogText, markDefeatedNPCs as bridgeNPCFates } from "./encounterService.js";

function makeCampaign(): Campaign {
  return new Campaign({ name: "The Ember Hollow Saga" });
}

describe("end_encounter's NPC-fate-bridging sync", () => {
  test("sets lastSeen on a campaign NPC whose combatant dropped to 0 hp", () => {
    const campaign = makeCampaign();
    campaign.addNPC({ name: "Grung the Butcher", description: "A brute", disposition: "Hostile" });
    const encounter = new Encounter([
      { name: "Grung the Butcher", hp: 0, maxHp: 20, ac: 14, initiative: 10, isPersistedCharacter: false, xp: 100 },
    ]);

    const defeatedNPCs = bridgeNPCFates(encounter, campaign);

    assert.deepEqual(defeatedNPCs, ["Grung the Butcher"]);
    assert.equal(
      campaign.npcs.find(n => n.name === "Grung the Butcher")!.lastSeen,
      "Defeated in the party's last encounter.",
    );
  });

  test("a downed campaign NPC ally on the party's team is not marked or logged as defeated", () => {
    const campaign = makeCampaign();
    campaign.addNPC({ name: "Brother Aldous", description: "A friendly cleric", disposition: "Friendly" });
    const encounter = new Encounter([
      { name: "Hero", hp: 10, maxHp: 10, ac: 15, initiative: 12, isPersistedCharacter: true, xp: 0, team: "party" },
      { name: "Brother Aldous", hp: 0, maxHp: 12, ac: 13, initiative: 8, isPersistedCharacter: false, xp: 50, team: "party" },
    ]);
    const isParty = (c: { name: string }) => c.name === "Hero";

    const defeatedNPCs = bridgeNPCFates(encounter, campaign, isParty);

    assert.deepEqual(defeatedNPCs, []);
    assert.equal(campaign.npcs.find(n => n.name === "Brother Aldous")!.lastSeen, undefined);
    assert.match(composeEndEncounterLogText(encounter, 0, defeatedNPCs, isParty), /Defeated: none\./);
  });

  test("leaves a surviving NPC's lastSeen untouched", () => {
    const campaign = makeCampaign();
    campaign.addNPC({ name: "Grung the Butcher", description: "A brute", disposition: "Hostile" });
    const encounter = new Encounter([
      { name: "Grung the Butcher", hp: 5, maxHp: 20, ac: 14, initiative: 10, isPersistedCharacter: false, xp: 100 },
    ]);

    const defeatedNPCs = bridgeNPCFates(encounter, campaign);

    assert.deepEqual(defeatedNPCs, []);
    assert.equal(campaign.npcs.find(n => n.name === "Grung the Butcher")!.lastSeen, undefined);
  });

  test("ignores a defeated ad-hoc combatant that isn't a tracked campaign NPC", () => {
    const campaign = makeCampaign();
    const encounter = new Encounter([
      { name: "Goblin 1", hp: 0, maxHp: 7, ac: 12, initiative: 10, isPersistedCharacter: false, xp: 50 },
    ]);

    const defeatedNPCs = bridgeNPCFates(encounter, campaign);

    assert.deepEqual(defeatedNPCs, []);
  });

  test("ignores a persisted-character combatant at 0 hp, even if its name matches a campaign NPC", () => {
    const campaign = makeCampaign();
    campaign.addNPC({ name: "Percy", description: "A party member", disposition: "Friendly" });
    const encounter = new Encounter([
      { name: "Percy", hp: 0, maxHp: 10, ac: 15, initiative: 10, isPersistedCharacter: true, xp: 0 },
    ]);

    const defeatedNPCs = bridgeNPCFates(encounter, campaign);

    assert.deepEqual(defeatedNPCs, []);
    assert.equal(campaign.npcs.find(n => n.name === "Percy")!.lastSeen, undefined);
  });
});

describe("end_encounter's richer log entry", () => {
  test("names survivors, a fallen party member, a tracked NPC, and an untracked monster", () => {
    const encounter = new Encounter([
      { name: "Percy", hp: 12, maxHp: 12, ac: 15, initiative: 20, isPersistedCharacter: true, xp: 0 },
      { name: "Vex", hp: 0, maxHp: 10, ac: 13, initiative: 15, isPersistedCharacter: true, xp: 0, isDead: true },
      {
        name: "Grung the Butcher",
        hp: 0,
        maxHp: 20,
        ac: 14,
        initiative: 10,
        isPersistedCharacter: false,
        xp: 100,
      },
      {
        name: "Goblin 1",
        hp: 0,
        maxHp: 7,
        ac: 12,
        initiative: 5,
        isPersistedCharacter: false,
        xp: 50,
        monsterName: "Goblin",
      },
    ]);

    const text = composeEndEncounterLogText(encounter, 150);

    assert.equal(
      text,
      "Encounter ended: 150 XP earned. Survivors: Percy. Fallen: Vex. Defeated: Grung the Butcher, Goblin.",
    );
  });

  test("says 'Fallen: none' when no party member went down", () => {
    const encounter = new Encounter([
      { name: "Percy", hp: 12, maxHp: 12, ac: 15, initiative: 20, isPersistedCharacter: true, xp: 0 },
      { name: "Goblin 1", hp: 0, maxHp: 7, ac: 12, initiative: 5, isPersistedCharacter: false, xp: 50 },
    ]);

    const text = composeEndEncounterLogText(encounter, 50);

    assert.match(text, /Fallen: none\./);
  });

  test("says 'Defeated: none' when every enemy survived", () => {
    const encounter = new Encounter([
      { name: "Percy", hp: 12, maxHp: 12, ac: 15, initiative: 20, isPersistedCharacter: true, xp: 0 },
      { name: "Goblin 1", hp: 3, maxHp: 7, ac: 12, initiative: 5, isPersistedCharacter: false, xp: 50 },
    ]);

    const text = composeEndEncounterLogText(encounter, 0);

    assert.match(text, /Defeated: none\./);
  });
});
