import "./testDataDir.js"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { Character } from "./character.js"
import { deleteCharacter, exists as characterExists, loadOrThrow, save as saveCharacter } from "./characterStore.js"
import { startEncounter } from "./encounterService.js"
import {
  applyPartyLoadoutActions,
  buildPartyArmory,
  equipPartyItem,
  evaluateItemForCharacter,
  proposePartyLoadout,
  transferPartyItem,
} from "./partyInventory.js"

function makeTestParty() {
  const rogue = new Character({
    name: "InvTestRogue",
    characterClass: "Rogue",
    level: 1,
    abilityScores: { str: 10, dex: 17, con: 14, int: 10, wis: 12, cha: 12 },
    maxHP: 10,
    ac: 14,
    proficiencies: [
      "Stealth",
      "Armor Training: Light armor",
      "Weapon Proficiencies: Simple weapons and Martial weapons that have the Finesse or Light property",
    ],
    expertise: ["Stealth"],
    weaponMasteries: ["Dagger", "Shortbow"],
    inventory: [
      { name: "Leather Armor", equipped: true, slot: "armor" },
      { name: "Dagger", equipped: true, slot: "weapon" },
      { name: "Studded Leather Armor", equipped: false },
      { name: "Breastplate", equipped: false },
      { name: "Cloak of Protection", equipped: false, slot: "accessory", acBonus: 1, savingThrowBonus: 1 },
      { name: "Chain Mail", equipped: false },
      { name: "Healer's Kit", equipped: false, quantity: 1 },
    ],
  })

  const cleric = new Character({
    name: "InvTestCleric",
    characterClass: "Cleric",
    level: 1,
    abilityScores: { str: 12, dex: 14, con: 12, int: 10, wis: 16, cha: 12 },
    maxHP: 9,
    ac: 17,
    proficiencies: [
      "Armor Training: Light and Medium armor and Shields",
      "Weapon Proficiencies: Simple weapons",
    ],
    inventory: [
      { name: "Chain Shirt", equipped: true, slot: "armor" },
      { name: "Shield", equipped: true, slot: "shield" },
      { name: "Mace", equipped: true, slot: "weapon" },
    ],
  })

  const wizard = new Character({
    name: "InvTestWizard",
    characterClass: "Wizard",
    level: 1,
    abilityScores: { str: 8, dex: 14, con: 12, int: 17, wis: 12, cha: 10 },
    maxHP: 7,
    ac: 12,
    proficiencies: ["Weapon Proficiencies: Simple weapons"],
    inventory: [
      { name: "Quarterstaff", equipped: true, slot: "weapon" },
      { name: "Spellbook", equipped: false },
    ],
  })

  return { rogue, cleric, wizard }
}

describe("party inventory comparison & suitability engine", () => {
  test("evaluates 5e armor proficiency, Stealth disadvantage, STR minimums, and exact AC/save deltas", () => {
    const { rogue, cleric, wizard } = makeTestParty()

    // Studded Leather on Rogue: +1 AC upgrade over Leather Armor
    const studded = evaluateItemForCharacter(rogue, { name: "Studded Leather Armor", equipped: false })!
    assert.equal(studded.proficient, true)
    assert.equal(studded.verdict, "upgrade")
    assert.equal(studded.replaces?.name, "Leather Armor")
    assert.equal(studded.deltas.find(d => d.label === "AC")?.after, "15")
    assert.equal(studded.shortBadge, "+1 AC")

    // Chain Mail on Rogue: non-proficient (unusable) + STR 13 & Stealth warnings
    const chainMail = evaluateItemForCharacter(rogue, { name: "Chain Mail", equipped: false })!
    assert.equal(chainMail.proficient, false)
    assert.equal(chainMail.verdict, "unusable")
    assert.ok(chainMail.warnings.some(w => /Not proficient/i.test(w)))
    assert.ok(chainMail.warnings.some(w => /STR 13/i.test(w)))
    assert.ok(chainMail.warnings.some(w => /Stealth/i.test(w)))

    // Breastplate on Cleric: proficient, +1 AC over Chain Shirt + Shield (17 -> 18)
    const breastplate = evaluateItemForCharacter(cleric, { name: "Breastplate", equipped: false })!
    assert.equal(breastplate.proficient, true)
    assert.equal(breastplate.verdict, "upgrade")
    assert.equal(breastplate.replaces?.name, "Chain Shirt")
    assert.equal(breastplate.deltas.find(d => d.label === "AC")?.after, "18")

    // Armor & Shield on Wizard: never recommended (unusable)
    const wizLeather = evaluateItemForCharacter(wizard, { name: "Studded Leather Armor", equipped: false })!
    const wizShield = evaluateItemForCharacter(wizard, { name: "Shield", equipped: false })!
    assert.equal(wizLeather.proficient, false)
    assert.equal(wizLeather.verdict, "unusable")
    assert.equal(wizShield.proficient, false)
    assert.equal(wizShield.verdict, "unusable")

    // Cloak of Protection on Wizard: proficient accessory, +1 AC & +1 Saves
    const wizCloak = evaluateItemForCharacter(wizard, {
      name: "Cloak of Protection",
      equipped: false,
      slot: "accessory",
      acBonus: 1,
      savingThrowBonus: 1,
    })!
    assert.equal(wizCloak.proficient, true)
    assert.equal(wizCloak.verdict, "upgrade")
    assert.equal(wizCloak.deltas.find(d => d.label === "AC")?.diff, "+1")
    assert.equal(wizCloak.deltas.find(d => d.label === "All Saves")?.diff, "+1")

    // Arcane Focus (Quarterstaff) is recognized as an equippable Quarterstaff weapon + focus, and Holy Symbol as an equippable accessory focus
    const staffFocus = evaluateItemForCharacter(wizard, { name: "Arcane Focus (Quarterstaff)", equipped: false })!
    assert.equal(staffFocus.slot, "weapon")
    assert.equal(staffFocus.proficient, true)
    const holySymbol = evaluateItemForCharacter(cleric, { name: "Holy Symbol", equipped: false })!
    assert.equal(holySymbol.slot, "accessory")
    assert.equal(holySymbol.proficient, true)
  })

  test("buildPartyArmory & proposePartyLoadout assign best gear across members without conflicts", () => {
    const { rogue, cleric, wizard } = makeTestParty()
    const armory = buildPartyArmory([rogue, cleric, wizard], false)

    // Breastplate sitting in Rogue's pack is flagged "Best for: InvTestCleric"
    const bpEntry = armory.items.find(x => x.item.name === "Breastplate")!
    assert.equal(bpEntry.owner, "InvTestRogue")
    assert.equal(bpEntry.bestFor?.characterName, "InvTestCleric")
    assert.equal(bpEntry.bestFor?.isOwner, false)

    // Optimizer proposes Studded Leather -> Rogue, Breastplate -> Cleric, Cloak of Protection -> someone (each item once!)
    const proposals = proposePartyLoadout([rogue, cleric, wizard])
    const byItem = new Map(proposals.map(p => [p.itemName, p]))
    assert.equal(byItem.get("Studded Leather Armor")?.toCharacter, "InvTestRogue")
    assert.equal(byItem.get("Breastplate")?.fromCharacter, "InvTestRogue")
    assert.equal(byItem.get("Breastplate")?.toCharacter, "InvTestCleric")
    assert.ok(byItem.has("Cloak of Protection"))
    assert.ok(!byItem.has("Chain Mail"), "nobody is proficient in Heavy armor")

    // Redundant/weaker unequipped weapons do NOT get falsely badged as bestFor when a hero has 0 weapons equipped
    const unequippedRogue = new Character({
      name: "FreshRogue",
      characterClass: "Rogue",
      level: 1,
      abilityScores: { str: 10, dex: 17, con: 14, int: 10, wis: 12, cha: 12 },
      maxHP: 10,
      ac: 14,
      proficiencies: ["Armor Training: Light armor", "Weapon Proficiencies: Simple weapons and Martial weapons that have the Finesse or Light property"],
      weaponMasteries: ["Shortbow", "Dagger"],
      inventory: [
        { name: "Leather Armor", equipped: true, slot: "armor" },
        { name: "Shortbow", equipped: false },
        { name: "2 Daggers", equipped: false },
        { name: "Spear", equipped: false },
        { name: "Scimitar", equipped: false },
      ],
    })
    const freshArmory = buildPartyArmory([unequippedRogue], false)
    const flagged = freshArmory.items.filter(x => x.bestFor !== null).map(x => x.item.name).sort()
    assert.deepEqual(flagged, ["2 Daggers", "Shortbow"])
  })

  test("equipPartyItem, transferPartyItem, and applyPartyLoadoutActions update disk sheets and sync active encounter AC", () => {
    const { rogue, cleric, wizard } = makeTestParty()
    saveCharacter(rogue)
    saveCharacter(cleric)
    saveCharacter(wizard)
    try {
      const enc = startEncounter(null, [
        { name: rogue.name, modifier: 3, team: "party" },
        { name: cleric.name, modifier: 2, team: "party" },
        { name: wizard.name, modifier: 2, team: "party" },
      ])

      // Direct equip on Rogue: Studded Leather -> AC 15 on sheet AND active encounter
      const eq = equipPartyItem(rogue.name, "Studded Leather Armor", true, enc)
      assert.equal(eq.effectiveAC, 15)
      assert.deepEqual(eq.unequipped, ["Leather Armor"])
      assert.equal(loadOrThrow(rogue.name).effectiveAC(), 15)
      assert.equal(enc.combatantNamed(rogue.name).ac, 15)

      // Transfer & equip Breastplate from Rogue -> Cleric: AC 18 on sheet AND active encounter
      const tr = transferPartyItem(rogue.name, cleric.name, "Breastplate", { equip: true }, enc)
      assert.equal(tr.equipped, true)
      assert.deepEqual(tr.unequipped, ["Chain Shirt"])
      assert.ok(!loadOrThrow(rogue.name).inventory.some(i => i.name === "Breastplate"))
      assert.equal(loadOrThrow(cleric.name).effectiveAC(), 18)
      assert.equal(enc.combatantNamed(cleric.name).ac, 18)

      // Batch apply Cloak of Protection from Rogue -> Wizard
      const batch = applyPartyLoadoutActions(
        [{ fromCharacter: rogue.name, toCharacter: wizard.name, itemName: "Cloak of Protection" }],
        enc,
      )
      assert.equal(batch.applied.length, 1)
      assert.equal(batch.skipped.length, 0)
      assert.equal(loadOrThrow(wizard.name).effectiveAC(), 13)
      assert.equal(enc.combatantNamed(wizard.name).ac, 13)
    } finally {
      for (const n of [rogue.name, cleric.name, wizard.name]) {
        if (characterExists(n)) deleteCharacter(n)
      }
    }
  })

  test("explicit main/off/ranged hand equipping supports dual-wielding alongside a ranged weapon, hand moves, and shield/2H eviction", () => {
    const fighter = new Character({
      name: "HandSlotFighter",
      characterClass: "Fighter",
      level: 1,
      abilityScores: { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 },
      maxHP: 12,
      ac: 16,
      proficiencies: [
        "Armor Training: Light, Medium, and Heavy armor and Shields",
        "Weapon Proficiencies: Simple and Martial weapons",
      ],
      inventory: [
        { name: "Chain Mail", equipped: true, slot: "armor" },
        { name: "Shortsword", equipped: false }, // idx 1 (1H Light)
        { name: "Dagger", equipped: false }, // idx 2 (1H Light)
        { name: "Dagger", equipped: false }, // idx 3 (1H Light)
        { name: "Shortbow", equipped: false }, // idx 4 (Ranged)
        { name: "Shield", equipped: false }, // idx 5 (Shield)
        { name: "Greatsword", equipped: false }, // idx 6 (2H Melee)
      ],
    })
    saveCharacter(fighter)
    try {
      // Equip Shortsword in Main Hand, Dagger #1 (idx 2) in Off-Hand, and Shortbow in Ranged simultaneously
      const rMain = equipPartyItem(fighter.name, "Shortsword", true, null, { itemIndex: 1, hand: "main" })
      assert.equal(rMain.hand, "main")
      const rOff = equipPartyItem(fighter.name, "Dagger", true, null, { itemIndex: 2, hand: "off" })
      assert.equal(rOff.hand, "off")
      assert.deepEqual(rOff.unequipped, [])
      const rRanged = equipPartyItem(fighter.name, "Shortbow", true, null, { itemIndex: 4, hand: "ranged" })
      assert.equal(rRanged.hand, "ranged")
      assert.deepEqual(rRanged.unequipped, [])

      let saved = loadOrThrow(fighter.name)
      assert.equal(saved.inventory[1].equipped, true)
      assert.equal(saved.inventory[1].hand, "main")
      assert.equal(saved.inventory[2].equipped, true)
      assert.equal(saved.inventory[2].hand, "off")
      assert.equal(saved.inventory[3].equipped, false)
      assert.equal(saved.inventory[4].equipped, true)
      assert.equal(saved.inventory[4].hand, "ranged")

      // Move Dagger #1 (idx 2) from Off-Hand to Main Hand -> evicts Shortsword from Main Hand, keeps Shortbow
      const rMove = equipPartyItem(fighter.name, "Dagger", true, null, { itemIndex: 2, hand: "main" })
      assert.equal(rMove.hand, "main")
      assert.deepEqual(rMove.unequipped, ["Shortsword"])
      saved = loadOrThrow(fighter.name)
      assert.equal(saved.inventory[1].equipped, false)
      assert.equal(saved.inventory[1].hand, undefined)
      assert.equal(saved.inventory[2].equipped, true)
      assert.equal(saved.inventory[2].hand, "main")
      assert.equal(saved.inventory[4].equipped, true)

      // Equip Dagger #2 (idx 3) in Off-Hand, then equip Shield -> evicts Dagger #2, keeps Main Hand Dagger #1 & Shortbow
      equipPartyItem(fighter.name, "Dagger", true, null, { itemIndex: 3, hand: "off" })
      const rShield = equipPartyItem(fighter.name, "Shield", true, null, { itemIndex: 5 })
      assert.deepEqual(rShield.unequipped, ["Dagger"])
      saved = loadOrThrow(fighter.name)
      assert.equal(saved.inventory[2].equipped, true)
      assert.equal(saved.inventory[3].equipped, false)
      assert.equal(saved.inventory[5].equipped, true)
      assert.equal(saved.effectiveAC(), 18)

      // Equipping an Off-Hand weapon evicts the Shield (and drops AC back to 16)
      const rOffAgain = equipPartyItem(fighter.name, "Dagger", true, null, { itemIndex: 3, hand: "off" })
      assert.deepEqual(rOffAgain.unequipped, ["Shield"])
      assert.equal(rOffAgain.effectiveAC, 16)

      // Equipping a 2H melee weapon (Greatsword) in Main Hand evicts BOTH Main Hand and Off-Hand weapons, keeps Shortbow
      const r2h = equipPartyItem(fighter.name, "Greatsword", true, null, { itemIndex: 6, hand: "main" })
      assert.equal(r2h.hand, "main")
      assert.deepEqual(r2h.unequipped.sort(), ["Dagger", "Dagger"])
      saved = loadOrThrow(fighter.name)
      assert.equal(saved.inventory[2].equipped, false)
      assert.equal(saved.inventory[3].equipped, false)
      assert.equal(saved.inventory[4].equipped, true)
      assert.equal(saved.inventory[6].equipped, true)
      assert.equal(saved.inventory[6].hand, "main")
    } finally {
      if (characterExists(fighter.name)) deleteCharacter(fighter.name)
    }
  })
})
