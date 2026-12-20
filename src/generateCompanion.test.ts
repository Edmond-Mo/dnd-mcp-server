import "./testDataDir.js"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import path from "path"
import { dataDir } from "./paths.js"
import { Campaign } from "./campaign.js"
import { save as saveCampaign } from "./campaignStore.js"
import { buildCharacterFromSRD } from "./characterBuilder.js"
import { Character } from "./character.js"
import { exists, listCharacters, save } from "./characterStore.js"
import { generateCompanion, speciesNamedIn } from "./party.js"
import { loadCampaignSeed } from "./campaignSeed.js"

describe("generateCompanion", () => {
  test("rolls a companion unlike the party, with a persona, and adds it to the party", () => {
    save(new Character({
      ...buildCharacterFromSRD({
        name: "Hero", species: "Human", class: "Fighter", background: "Soldier",
        abilityScores: { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 },
        abilityScoreIncrease: { str: 2, con: 1 }, skillProficiencies: ["Perception", "Survival"],
        backgroundToolChoice: "Gaming Set, Dice", classEquipmentChoice: "A", backgroundEquipmentChoice: "A",
      }),
      isPlayerCharacter: true,
    }))
    const campaign = new Campaign({ name: "Companion Test" })
    campaign.addPartyMember("Hero")
    saveCampaign(campaign)

    for (let i = 0; i < 5; i++) {
      const { character, formerOccupation } = generateCompanion(campaign)
      assert.notEqual(character.characterClass, "Fighter")
      assert.notEqual(character.race, "Human")
      assert.match(character.persona!.quirks!, /, but .+\. Looks: /)
      assert.match(character.persona!.quirks!, /Under pressure -- attacked: .+; flattered: /)
      assert.match(character.persona!.motivation!, /\([a-z -]+: [^)]+\)$/)
      assert.ok(formerOccupation)
      assert.ok(exists(character.name))
      assert.ok(campaign.partyMembers.includes(character.name))
    }
  })

  test("builds at the given level, with a subclass, spells for a caster, and masteries for a martial class", () => {
    for (let i = 0; i < 6; i++) {
      const { character } = generateCompanion(null, 3)
      assert.equal(character.level, 3)
      assert.ok(character.xp >= 900)
      assert.ok(character.subclass, `${character.characterClass} has no subclass`)
      if (["Fighter", "Barbarian", "Rogue", "Ranger", "Paladin"].includes(character.characterClass!)) assert.ok(character.weaponMasteries.length >= 2)
      if (["Wizard", "Sorcerer", "Cleric", "Druid", "Bard", "Warlock"].includes(character.characterClass!)) assert.ok(character.spells.length >= 4)
    }
  })

  test("a failed party save removes the new companion again", () => {
    const campaign = new Campaign({ name: "Broken" })
    // Its save target is a non-empty folder, so the rename onto it fails.
    const target = path.join(dataDir, "campaigns", "broken.json")
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(path.join(target, "keep"), "")
    const before = listCharacters().characters.length
    assert.throws(() => generateCompanion(campaign))
    assert.equal(listCharacters().characters.length, before)
  })

  test("fromNpc turns a seed's companion into a party member and removes the NPC", () => {
    const campaign = new Campaign({ name: "Warbands", ...loadCampaignSeed("the-gathering-warbands") })
    saveCampaign(campaign)
    const { character } = generateCompanion(campaign, 2, Math.random, { fromNpc: "ilse varrow" })
    assert.equal(character.name, "Sergeant Ilse Varrow")
    assert.equal(character.level, 2)
    assert.ok(["Barbarian", "Fighter", "Monk", "Paladin", "Ranger", "Rogue"].includes(character.characterClass!), character.characterClass)
    assert.match(character.persona!.motivation!, /soldiers home alive/)
    assert.match(character.persona!.quirks!, /Looks: A scarred, practical garrison sergeant/)
    assert.ok(character.persona!.voice)
    assert.ok(exists(character.name))
    assert.ok(campaign.partyMembers.includes(character.name))
    assert.ok(!campaign.npcs.some(n => n.name === character.name))
    // Now a saved character, so it can't be made twice.
    campaign.addNPC({ name: "Sergeant Ilse Varrow", description: "x", disposition: "friendly" })
    assert.throws(() => generateCompanion(campaign, 1, Math.random, { fromNpc: "Sergeant Ilse Varrow" }), /already saved as a character/)
  })

  test("fromNpc keeps the NPC: Durra Coalhand becomes a Dwarf Cleric with no rolled past", () => {
    const campaign = new Campaign({ name: "Karth Molun", ...loadCampaignSeed("silence-from-karth-molun") })
    saveCampaign(campaign)
    const { character, formerOccupation } = generateCompanion(campaign, 1, Math.random, { fromNpc: "Durra Coalhand" })
    assert.equal(character.race, "Dwarf")
    assert.equal(character.characterClass, "Cleric")
    assert.equal(formerOccupation, undefined)
  })

  test("speciesNamedIn reads names, plurals and adjectives", () => {
    assert.equal(speciesNamedIn("A stern dwarven ward-keeper"), "Dwarf")
    assert.equal(speciesNamedIn("raised by elves in the north"), "Elf")
    assert.equal(speciesNamedIn("a gnomish tinker"), "Gnome")
    assert.equal(speciesNamedIn("two goliaths at the gate"), "Goliath")
    assert.equal(speciesNamedIn("a broad, quiet ferryman"), undefined)
  })

  test("fromNpc refuses with no campaign, an unknown NPC, or a defeated one", () => {
    assert.throws(() => generateCompanion(null, 1, Math.random, { fromNpc: "Anyone" }), /needs an active campaign/)
    const campaign = new Campaign({ name: "Refusals" })
    campaign.addNPC({ name: "Old Bram", description: "A ferryman.", disposition: "slain by the party" })
    assert.throws(() => generateCompanion(campaign, 1, Math.random, { fromNpc: "Zzyzx Qwvt" }), /No NPC named/)
    assert.throws(() => generateCompanion(campaign, 1, Math.random, { fromNpc: "Old Bram" }), /dead or defeated/)
  })

  test("fromNpc refuses the villain's circle and unfriendly NPCs until they're turned", () => {
    const campaign = new Campaign({ name: "Plotters", ...loadCampaignSeed("the-gathering-warbands") })
    // "respects a hard bargain over a friendly one" says friendly, but not as a disposition.
    assert.throws(
      () => generateCompanion(campaign, 1, Math.random, { fromNpc: "Krogar Deepstone" }),
      /^Error: Krogar Deepstone is part of Grash Ironjaw's plot; turn them first in play \(upsert_npc disposition\), then try again\.$/,
    )
    campaign.addNPC({ name: "Sour Tollman", description: "A gate warden.", disposition: "hostile" })
    assert.throws(() => generateCompanion(campaign, 1, Math.random, { fromNpc: "Sour Tollman" }), /isn't friendly \(disposition: "hostile"\); turn them first/)
    campaign.updateNPC("Krogar Deepstone", { disposition: "friendly, after the party spared his kin" })
    saveCampaign(campaign)
    assert.equal(generateCompanion(campaign, 1, Math.random, { fromNpc: "Krogar Deepstone" }).character.name, "Krogar Deepstone")
  })

  test("fromNpc takes the species its description names", () => {
    const campaign = new Campaign({ name: "Kin" })
    campaign.addNPC({ name: "Tolla Brask", description: "A soot-stained dwarf smith.", disposition: "friendly" })
    saveCampaign(campaign)
    assert.equal(generateCompanion(campaign, 1, Math.random, { fromNpc: "Tolla Brask" }).character.race, "Dwarf")
  })

  test("fromNpc keeps the NPC when the party save fails", () => {
    const campaign = new Campaign({ name: "Brokentwo" })
    campaign.addNPC({ name: "Wenna Fairwind", description: "A courier.", disposition: "friendly", motive: "Wants a quiet road." })
    const target = path.join(dataDir, "campaigns", "brokentwo.json")
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(path.join(target, "keep"), "")
    assert.throws(() => generateCompanion(campaign, 1, Math.random, { fromNpc: "Wenna Fairwind" }))
    assert.ok(!exists("Wenna Fairwind"))
    assert.ok(campaign.npcs.some(n => n.name === "Wenna Fairwind"))
  })
})
