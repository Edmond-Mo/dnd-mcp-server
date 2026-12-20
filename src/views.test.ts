import "./testDataDir.js"
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { Campaign } from "./campaign.js"
import { Character } from "./character.js"
import { save } from "./characterStore.js"
import { Encounter } from "./encounter.js"
import { campaignView, characterView, encounterView, partyView } from "./views.js"

const scores = { str: 10, dex: 14, con: 10, int: 10, wis: 10, cha: 10 }

describe("views", () => {
  test("campaignView hides secrets only when asked, in both details", () => {
    const campaign = new Campaign({ name: "Views" })
    campaign.addSecret("the well is cursed")
    assert.deepEqual(campaignView(campaign).unrevealedSecrets, ["the well is cursed"])
    assert.equal("unrevealedSecrets" in campaignView(campaign, { withSecrets: false }), false)
    assert.equal(campaignView(campaign, { detail: "full" }).secrets?.length, 1)
    assert.equal("secrets" in campaignView(campaign, { detail: "full", withSecrets: false }), false)
  })

  test("campaignView full cuts the log to its last entries unless fullLog", () => {
    const campaign = new Campaign({ name: "Views Log" })
    for (let i = 0; i < 5; i++) campaign.addLogEntry(`entry ${i}`)
    const full = campaignView(campaign, { detail: "full", limit: 2 }) as { log: { text: string }[]; logTotalCount: number }
    assert.deepEqual(full.log.map(e => e.text), ["entry 3", "entry 4"])
    assert.equal(full.logTotalCount, 5)
    assert.equal((campaignView(campaign, { detail: "full", limit: 2, fullLog: true }) as { log: unknown[] }).log.length, 5)
  })

  test("partyView resolves saved members and lists the missing", () => {
    save(new Character({ name: "View Hero", abilityScores: scores, maxHP: 9, ac: 12 }))
    const campaign = new Campaign({ name: "Views Party", partyMembers: ["View Hero", "Ghost"] })
    const { roster, skipped } = partyView(campaign)
    assert.deepEqual(roster.map(r => r.name), ["View Hero"])
    assert.equal(skipped.length, 1)
  })

  test("characterView and encounterView add the computed status", () => {
    const character = new Character({ name: "View Rogue", abilityScores: scores, maxHP: 9, ac: 12 })
    assert.equal(characterView(character).effectiveAC, 12)
    const encounter = new Encounter([{ name: "Rat", hp: 1, maxHp: 1, ac: 10, initiative: 5, isPersistedCharacter: false, xp: 10 }])
    const view = encounterView(encounter)
    assert.equal(view.currentTurn.name, "Rat")
    assert.equal(view.combatOver, true)
  })
})

describe("DM rulings", () => {
  test("stay in the log but out of the session brief", async () => {
    const { RULING_PREFIX } = await import("./campaign.js")
    const campaign = new Campaign({ name: "Views Rulings" })
    campaign.addLogEntry("the bridge fell")
    campaign.addLogEntry(RULING_PREFIX + "Mira was given a Ring of Protection")
    assert.deepEqual(campaignView(campaign).recentLog.map((e: { text: string }) => e.text), ["the bridge fell"])
    assert.equal(campaign.log.length, 2)
  })
})
