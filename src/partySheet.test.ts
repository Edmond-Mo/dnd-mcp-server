import "./testDataDir.js"
import { describe, test, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Campaign } from "./campaign.js"
import { save as saveCampaign, deleteNamed as deleteCampaignNamed, existsNamed as campaignExistsNamed } from "./campaignStore.js"
import { Character } from "./character.js"
import { save as saveCharacter, deleteCharacter, exists as characterExists } from "./characterStore.js"
import { buildPartySheetPayload, loadCharacterPortrait, toKebabSlug } from "./partySheet.js"

const TEST_CAMPAIGN = "The Fen's Test"
const TEST_CHAR = "Lassie Test"
let tmpCampaignsDir = ""
const prevCampaignsEnv = process.env.DND_MCP_CAMPAIGNS_DIR

beforeEach(() => {
  tmpCampaignsDir = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-mcp-party-sheet-"))
  process.env.DND_MCP_CAMPAIGNS_DIR = tmpCampaignsDir
})

afterEach(() => {
  if (campaignExistsNamed(TEST_CAMPAIGN)) deleteCampaignNamed(TEST_CAMPAIGN)
  if (characterExists(TEST_CHAR)) deleteCharacter(TEST_CHAR)
  if (prevCampaignsEnv === undefined) delete process.env.DND_MCP_CAMPAIGNS_DIR
  else process.env.DND_MCP_CAMPAIGNS_DIR = prevCampaignsEnv
  if (tmpCampaignsDir) fs.rmSync(tmpCampaignsDir, { recursive: true, force: true })
})

describe("partySheet service", () => {
  test("toKebabSlug handles apostrophes, punctuation, and spaces like workspace folders", () => {
    assert.equal(toKebabSlug("The Fen's Bargain"), "the-fens-bargain")
    assert.equal(toKebabSlug("Milo Corvus"), "milo-corvus")
    assert.equal(toKebabSlug("Lassie Vale"), "lassie-vale")
  })

  test("builds secret-free payload with Harptos clock, computed skills/saves, and fast unchanged hash check", () => {
    const hero = new Character({
      name: TEST_CHAR,
      abilityScores: { str: 10, dex: 14, con: 12, int: 18, wis: 12, cha: 10 },
      maxHP: 8,
      hp: 6,
      ac: 12,
      level: 1,
      xp: 75,
      race: "Human",
      characterClass: "Wizard",
      proficiencies: ["Arcana", "Perception"],
      expertise: ["Arcana"],
      savingThrowProficiencies: ["int", "wis"],
      inventory: [
        { name: "Leather Armor", equipped: true, slot: "armor" },
        { name: "Shortbow", equipped: false },
        { name: "Spellbook", equipped: false },
      ],
      spells: [
        { name: "Fire Bolt", source: "class" },
        { name: "Detect Magic", source: "class" },
        { name: "Sleep", source: "feat", free: true },
      ],
      weaponMasteries: ["Shortbow"],
      traits: [{ name: "Alert", source: "feat" }],
      gold: 25,
      isPlayerCharacter: true,
    })
    saveCharacter(hero)

    const camp = new Campaign({
      name: TEST_CAMPAIGN,
      setting: "Forgotten Realms — Sword Coast",
      partyMembers: [TEST_CHAR],
      secrets: [{ text: "Secret villain identity", revealed: false }],
    })
    camp.setWorldClock({ year: 1492, month: "Marpenoth", day: 14, hour: 21, minute: 30, weather: "Fen fog" })
    saveCampaign(camp)

    const first = buildPartySheetPayload()
    assert.equal(first.hasCampaign, true)
    assert.equal(first.unchanged, undefined)
    assert.equal(first.campaign?.setting, "Forgotten Realms — Sword Coast")
    assert.equal(first.campaign?.worldClock?.month, "Marpenoth")
    assert.equal(first.campaign?.worldClock?.weather, "Fen fog")
    // Must never leak DM secrets
    assert.equal(JSON.stringify(first).includes("Secret villain identity"), false)

    const member = first.party![0]
    assert.equal(member.sheet.name, TEST_CHAR)
    assert.equal(member.savingThrows.int.proficient, true)
    assert.equal(member.savingThrows.int.modifier, 6) // +4 INT + 2 prof
    assert.equal(member.skills.find(s => s.name === "Arcana")?.modifier, 8) // +4 INT + 4 expertise
    assert.equal(member.passivePerception, 13) // 10 + 1 WIS + 2 prof
    assert.equal(member.initiative, 4) // +2 DEX + 2 Alert
    assert.match(member.initiativeNote, /Alert \+2/)
    assert.equal(member.hitDie, "1d6")
    assert.equal(member.equipmentSlots.length, 6)
    assert.ok(member.equipmentSlots[0]?.tooltip?.meta?.some(x => /11 \+ Dex/i.test(x)))
    assert.ok(member.itemTooltips["Shortbow"]?.body?.includes("Vex:"))
    assert.equal(member.weaponMasteryDetails[0]?.mastery, "Vex")
    assert.equal(member.spellGroups?.cantrips[0]?.label, "Fire Bolt (1d10)")
    assert.match(member.spellGroups?.cantrips[0]?.desc ?? "", /mote of fire/i)
    assert.equal(member.spellGroups?.prepared[0]?.label, "Detect Magic (Ritual, Conc.)")
    assert.equal(member.spellGroups?.prepared[0]?.components, "V, S")
    assert.equal(member.spellGroups?.freeCast[0]?.label, "Sleep (Conc., 1/Long Rest)")
    const spellcastingFeat = member.features.find(f => f.name.startsWith("Spellcasting"))
    assert.ok(spellcastingFeat, "expected Wizard Spellcasting class feature")
    assert.match(spellcastingFeat.desc, /Spell Attack \+6 · Save DC 14/)
    assert.ok(member.features.some(f => f.name === "Arcane Recovery" && f.desc.length > 20))
    assert.ok(member.features.some(f => f.name === "Ritual Adept" && f.desc.length > 20))
    assert.ok(member.features.some(f => f.name === "Alert" && /Initiative/i.test(f.desc)))
    assert.equal(member.xpNextLevel, 300)
    assert.equal(member.xpProgressPct, 25)

    // Fast unchanged poll with identical hash
    const same = buildPartySheetPayload({ sinceHash: first.hash })
    assert.equal(same.unchanged, true)
    assert.equal(same.hash, first.hash)

    // Advance time -> hash changes and fresh clock is returned
    camp.advanceWorldClock({ hours: 2 })
    saveCampaign(camp)
    const updated = buildPartySheetPayload({ sinceHash: first.hash })
    assert.equal(updated.unchanged, undefined)
    assert.notEqual(updated.hash, first.hash)
    assert.equal(updated.campaign?.worldClock?.hour, 23)
  })

  test("loads active portrait version from manifest and blocks path traversal", () => {
    const hero = new Character({
      name: TEST_CHAR,
      abilityScores: { str: 10, dex: 12, con: 10, int: 10, wis: 10, cha: 10 },
      maxHP: 10,
      ac: 12,
    })
    saveCharacter(hero)
    const camp = new Campaign({ name: TEST_CAMPAIGN, partyMembers: [TEST_CHAR] })
    saveCampaign(camp)

    const portraitsRoot = path.join(tmpCampaignsDir, "the-fens-test", "portraits")
    const v2Dir = path.join(portraitsRoot, "lassie-test", "v2")
    fs.mkdirSync(v2Dir, { recursive: true })
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
    fs.writeFileSync(path.join(v2Dir, "upper.jpg"), fakeJpg)
    fs.writeFileSync(
      path.join(portraitsRoot, "manifest.json"),
      JSON.stringify({
        characters: {
          "lassie-test": {
            name: TEST_CHAR,
            activeVersion: 2,
            versions: [
              {
                version: 2,
                upper: "lassie-test/v2/upper.jpg",
                fullbody: "../../outside-secret.jpg",
                equipmentSnapshot: ["Charcoal Cloak", "Quarterstaff"],
              },
            ],
          },
        },
      }),
    )

    const payload = buildPartySheetPayload()
    assert.equal(payload.party![0].portrait.hasUpper, true)
    assert.equal(payload.party![0].portrait.hasFullbody, false) // traversal blocked!
    assert.equal(payload.party![0].portrait.activeVersion, 2)

    const upper = loadCharacterPortrait(TEST_CHAR, "upper")
    assert.equal(upper.version, 2)
    assert.equal(upper.mimeType, "image/jpeg")
    assert.ok(upper.dataUri.startsWith("data:image/jpeg;base64,"))
    assert.deepEqual(upper.equipmentSnapshot, ["Charcoal Cloak", "Quarterstaff"])

    assert.throws(() => loadCharacterPortrait(TEST_CHAR, "fullbody"), /No fullbody portrait found/)
  })

  test("aligns initiative with combat engine (Feat: Alert, gear bonuses, exhaustion), handles unarmored defense AC note, and hashes portrait files directly", () => {
    const monk = new Character({
      name: TEST_CHAR,
      characterClass: "Monk",
      abilityScores: { str: 10, dex: 16, con: 12, int: 10, wis: 16, cha: 10 },
      maxHP: 11,
      ac: 16, // Unarmored Defense (10 + DEX +3 + WIS +3)
      traits: [{ name: "Feat: Alert", source: "feat" }],
      inventory: [
        { name: "Stone of Good Luck", equipped: true, abilityCheckBonus: 1, savingThrowBonus: 1 },
        { name: "Ring of Protection", equipped: true, acBonus: 1, savingThrowBonus: 1 },
      ],
    })
    monk.addCondition("Exhaustion", { level: 1 })
    saveCharacter(monk)
    const camp = new Campaign({ name: TEST_CAMPAIGN, partyMembers: [TEST_CHAR] })
    saveCampaign(camp)

    const p1 = buildPartySheetPayload()
    const member = p1.party![0]
    // DEX +3 + Alert +2 + Stone +1 - Exhaustion 2 = +4
    assert.equal(member.initiative, 4)
    assert.match(member.initiativeNote, /DEX \+3/)
    assert.match(member.initiativeNote, /Alert \+2/)
    assert.match(member.initiativeNote, /Bonus \+1/)
    assert.match(member.initiativeNote, /Exhaustion -2/)
    assert.match(member.acNote, /Unarmored \(Base AC 16\)/)
    assert.match(member.acNote, /Bonuses \+1 AC/)

    // Adding a v1 fallback portrait without manifest.json changes the live poll hash immediately
    const v1Dir = path.join(tmpCampaignsDir, "the-fens-test", "portraits", "lassie-test", "v1")
    fs.mkdirSync(v1Dir, { recursive: true })
    fs.writeFileSync(path.join(v1Dir, "upper.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]))
    const p2 = buildPartySheetPayload({ sinceHash: p1.hash })
    assert.equal(p2.unchanged, undefined)
    assert.notEqual(p2.hash, p1.hash)
    assert.equal(p2.party![0].portrait.hasUpper, true)
  })

  test("equipment loadout uses 6 fixed slots strictly from equipped items, splits paired weapons, and never leaks unequipped loot", () => {
    const rogue = new Character({
      name: TEST_CHAR,
      characterClass: "Rogue",
      abilityScores: { str: 10, dex: 16, con: 14, int: 10, wis: 12, cha: 12 },
      maxHP: 10,
      ac: 14,
      inventory: [
        { name: "Leather Armor", equipped: true, slot: "armor" },
        { name: "2 Daggers", equipped: true, slot: "weapon" },
        { name: "Shortbow", equipped: true, slot: "weapon" },
        { name: "Shield", equipped: false, slot: "shield" }, // Looted, NOT equipped!
        { name: "Robe", equipped: false }, // Unequipped garment!
        { name: "Thieves' Tools", equipped: false },
      ],
    })
    saveCharacter(rogue)
    saveCampaign(new Campaign({ name: TEST_CAMPAIGN, partyMembers: [TEST_CHAR] }))

    const slots = buildPartySheetPayload().party![0].equipmentSlots
    assert.equal(slots.length, 6)
    assert.equal(slots[0].slot, "Armor")
    assert.equal(slots[0].item, "Leather Armor")
    assert.equal(slots[0].status, "Equipped")
    // Paired "2 Daggers" splits cleanly into Main Hand + Off-Hand (never leaks unequipped Shield!)
    assert.equal(slots[1].slot, "Off-Hand")
    assert.equal(slots[1].item, "Dagger")
    assert.equal(slots[1].status, "Dual-Wield")
    assert.equal(slots[2].slot, "Accessory 1")
    assert.equal(slots[2].status, "Empty")
    assert.equal(slots[3].slot, "Main Hand")
    assert.equal(slots[3].item, "Dagger")
    assert.equal(slots[3].status, "Equipped")
    assert.equal(slots[4].slot, "Ranged")
    assert.equal(slots[4].item, "Shortbow")
    assert.equal(slots[4].status, "Equipped")
    assert.equal(slots[5].slot, "Accessory 2")
    assert.equal(slots[5].status, "Empty")
    assert.ok(!slots.some(s => s.item === "Shield" || s.item === "Robe" || s.item === "Thieves' Tools" || s.status === "Carried"))

    // Equipping a newer melee weapon (Quarterstaff) alongside "2 Daggers" puts Quarterstaff in Main Hand and Dagger in Off-Hand
    rogue.unequipItem("Shortbow")
    rogue.addItem({ name: "Quarterstaff", slot: "weapon", equipped: true })
    saveCharacter(rogue)
    const slots2 = buildPartySheetPayload().party![0].equipmentSlots
    assert.equal(slots2[3].slot, "Main Hand")
    assert.equal(slots2[3].item, "Quarterstaff")
    assert.equal(slots2[1].slot, "Off-Hand")
    assert.equal(slots2[1].item, "Dagger")
  })
})
