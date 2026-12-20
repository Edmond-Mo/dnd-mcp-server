import "./testDataDir.js"
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { Character } from "./character.js"
import { loadOrThrow, save } from "./characterStore.js"
import { Encounter, type Combatant } from "./encounter.js"
import { applyEncounterDamage, castSpell } from "./encounterService.js"
import { addSheetSpell, prepareSpell, slotResourceName, spellSlotsFor, syncSpellSlots } from "./spellcasting.js"

const caster = (name: string, characterClass: string, level: number, extra: Partial<ConstructorParameters<typeof Character>[0]> = {}) => {
  const character = new Character({
    name,
    abilityScores: { str: 10, dex: 14, con: 14, int: 16, wis: 16, cha: 16 },
    maxHP: 40,
    ac: 12,
    characterClass,
    level,
    proficiencyBonus: level >= 5 ? 3 : 2,
    ...extra,
  })
  syncSpellSlots(character)
  save(character)
  return character
}
const slots = (c: Character) => Object.fromEntries(spellSlotsFor(c).slots)
const monster = (name: string, overrides: Partial<Combatant> = {}): Combatant => ({
  name, ac: 12, hp: 200, maxHp: 200, initiative: 1, isPersistedCharacter: false, xp: 0, monsterName: "Giant Rat", ...overrides,
})
const pc = (name: string, initiative = 20): Combatant => ({ name, ac: 12, hp: 40, maxHp: 40, initiative, isPersistedCharacter: true, xp: 0 })

describe("spell slots", () => {
  test("full, half and pact casters get the 2024 tables; others none", () => {
    assert.deepEqual(slots(caster("Slot Wiz", "Wizard", 5)), { 1: 4, 2: 3, 3: 2 })
    assert.deepEqual(slots(caster("Slot Pal 1", "Paladin", 1)), { 1: 2 })
    assert.deepEqual(slots(caster("Slot Pal 5", "Paladin", 5)), { 1: 4, 2: 2 })
    const warlock = caster("Slot Lock", "Warlock", 5)
    assert.deepEqual(slots(warlock), { 3: 2 })
    assert.equal(warlock.getResource(slotResourceName(3))?.recharge, "both")
    assert.deepEqual(slots(caster("Slot Fighter", "Fighter", 5)), {})
  })

  test("levelling up keeps spent slots spent and adds the new ones full", () => {
    const wizard = caster("Slot Grow", "Wizard", 1)
    wizard.useResource(slotResourceName(1))
    wizard.level = 3
    syncSpellSlots(wizard)
    assert.equal(wizard.getResource(slotResourceName(1))?.current, 3)
    assert.equal(wizard.getResource(slotResourceName(2))?.current, 2)
  })
})

describe("prepareSpell", () => {
  test("reads DC, attack bonus and scaled dice for the caster", () => {
    const wizard = caster("Prep Wiz", "Wizard", 5)
    // A non-SRD spell must not be cast as its closest SRD neighbour (a cantrip as a 2nd-level spell).
    assert.throws(() => prepareSpell(wizard, "Mind Sliver"), /closest is "Mind Spike"/)
    const fireball = prepareSpell(wizard, "Fireball")
    assert.deepEqual(fireball.action.damage, ["8d6 fire"])
    assert.deepEqual(fireball.action.dc, { ability: "dex", value: 14, onSave: "half" })
    assert.deepEqual(prepareSpell(wizard, "Fireball", 4).action.damage, ["9d6 fire"])
    const bolt = prepareSpell(wizard, "Fire Bolt")
    assert.equal(bolt.action.toHit, 6)
    assert.deepEqual(bolt.action.damage, ["2d10 fire"])
    assert.deepEqual(prepareSpell(wizard, "Magic Missile").action.damage, ["1d4+1 force"])
    assert.throws(() => prepareSpell(wizard, "Fireball", 2), /slot of level 3/)
  })

  test("Agonizing Blast kept as a trait adds the Cha modifier to each Eldritch Blast beam", () => {
    const plain = caster("Agon Plain", "Warlock", 1)
    assert.deepEqual(prepareSpell(plain, "Eldritch Blast").action.damage, ["1d10 force"])
    const lock = caster("Agon Lock", "Warlock", 1, { traits: [{ name: "Eldritch Invocation: Agonizing Blast" }] })
    assert.deepEqual(prepareSpell(lock, "Eldritch Blast").action.damage, ["1d10+3 force"])
  })

  test("healing adds the casting modifier; a buff makes no attack roll", () => {
    const cleric = caster("Prep Cleric", "Cleric", 1)
    assert.equal(prepareSpell(cleric, "Cure Wounds").healing, "2d8+3")
    assert.equal(prepareSpell(cleric, "Bless").action.toHit, undefined)
    assert.equal(prepareSpell(cleric, "Fireball").offList, true)
  })
})

describe("castSpell", () => {
  test("a Fireball spends one slot and resolves a save per target; a second slot that turn is refused", () => {
    caster("Cast Wiz", "Wizard", 5)
    const encounter = new Encounter([pc("Cast Wiz"), monster("Rat A"), monster("Rat B")])
    const { lines } = castSpell(encounter, { caster: "Cast Wiz", spell: "Fireball", targets: ["Rat A", "Rat B"] })
    assert.equal(lines.filter(l => /dex save vs Cast Wiz's Fireball/.test(l)).length, 2)
    assert.ok(encounter.combatantNamed("Rat A").hp < 200)
    assert.equal(loadOrThrow("Cast Wiz").getResource(slotResourceName(3))?.current, 1)
    assert.throws(() => castSpell(encounter, { caster: "Cast Wiz", spell: "Magic Missile", targets: ["Rat A"] }), /already used its action|one per turn/)
  })

  test("off the class list or out of slots, nothing is spent", () => {
    caster("Cast Fighter", "Fighter", 5)
    assert.throws(() => castSpell(null, { caster: "Cast Fighter", spell: "Fireball" }), /no Spellcasting/)
    const cleric = caster("Cast Cleric", "Cleric", 1)
    assert.throws(() => castSpell(null, { caster: "Cast Cleric", spell: "Fireball" }), /isn't on the Cleric spell list/)
    cleric.useResource(slotResourceName(1), 2)
    save(cleric)
    assert.throws(() => castSpell(null, { caster: "Cast Cleric", spell: "Bless" }), /no level 1 spell slots left/)
  })

  test("concentration: a new spell replaces the old, and damage forces a save", () => {
    caster("Conc Cleric", "Cleric", 3)
    castSpell(null, { caster: "Conc Cleric", spell: "Bless" })
    assert.equal(loadOrThrow("Conc Cleric").concentration, "Bless")
    const { line } = castSpell(null, { caster: "Conc Cleric", spell: "Hold Person" })
    assert.match(line, /stops concentrating on Bless/)
    const encounter = new Encounter([pc("Conc Cleric")])
    const hit = applyEncounterDamage(encounter, "Conc Cleric", 4)
    assert.match(hit.concentrationCheck ?? "", /CON save \d+ vs DC 10: (keeps|loses) concentration on Hold Person/)
  })

  test("healing out of a fight heals a saved target", () => {
    caster("Heal Cleric", "Cleric", 1)
    const patient = caster("Heal Patient", "Fighter", 1, { hp: 10 })
    castSpell(null, { caster: "Heal Cleric", spell: "Cure Wounds", targets: [patient.name] })
    assert.ok(loadOrThrow("Heal Patient").hp >= 15)
  })
})

describe("spells the cache leaves without damage types or healing", () => {
  test("Chromatic Orb deals the chosen type", () => {
    caster("Orb Sorc", "Sorcerer", 5)
    const encounter = new Encounter([pc("Orb Sorc"), monster("Orb Rat", { ac: 1 })])
    assert.throws(() => castSpell(encounter, { caster: "Orb Sorc", spell: "Chromatic Orb", targets: ["Orb Rat"] }), /pass damageType/)
    castSpell(encounter, { caster: "Orb Sorc", spell: "Chromatic Orb", targets: ["Orb Rat"], damageType: "fire" })
    assert.ok(encounter.combatantNamed("Orb Rat").hp < 200)
  })

  test("Dragon's Breath deals the chosen type on a failed save, half on a made one", () => {
    const spell = prepareSpell(caster("Breath Sorc", "Sorcerer", 5), "Dragon's Breath", 2, "cold")
    assert.deepEqual(spell.action.damage, ["3d6 cold"])
    assert.equal(spell.action.dc?.onSave, "half")
  })

  test("Sorcerous Burst deals the chosen type", () => {
    assert.deepEqual(prepareSpell(caster("Burst Sorc", "Sorcerer", 5), "Sorcerous Burst", undefined, "psychic").action.damage, ["2d8 psychic"])
  })

  test("Heal restores 70 HP, 10 more per slot above 6th", () => {
    const cleric = caster("Heal Big", "Cleric", 13)
    assert.equal(prepareSpell(cleric, "Heal", 7).healing, "80")
    caster("Heal Low", "Fighter", 1, { maxHP: 90, hp: 5 })
    castSpell(null, { caster: "Heal Big", spell: "Heal", targets: ["Heal Low"] })
    assert.equal(loadOrThrow("Heal Low").hp, 75)
  })

  test("Power Word Heal restores all HP", () => {
    caster("Word Bard", "Bard", 17)
    caster("Word Low", "Fighter", 1, { maxHP: 90, hp: 5 })
    const { line } = castSpell(null, { caster: "Word Bard", spell: "Power Word Heal", targets: ["Word Low"] })
    assert.equal(loadOrThrow("Word Low").hp, 90)
    assert.match(line, /regains all its HP/)
  })
})

describe("castSpell rules", () => {
  test("a healing spell on a dead target is refused before the slot or action is spent", () => {
    caster("Dead Cleric", "Cleric", 5)
    caster("Dead Ally", "Fighter", 1, { hp: 0, deathSaveFailures: 3 })
    const encounter = new Encounter([pc("Dead Cleric"), { ...pc("Dead Ally", 5), hp: 0, isDead: true }, monster("Dead Rat")])
    assert.throws(() => castSpell(encounter, { caster: "Dead Cleric", spell: "Cure Wounds", targets: ["Dead Ally"] }), /is dead/)
    assert.equal(loadOrThrow("Dead Cleric").getResource(slotResourceName(1))?.current, 4)
    assert.equal(encounter.combatantNamed("Dead Cleric").turnState, undefined)
  })


  test("the same cantrip twice in one turn is refused", () => {
    caster("Rule Wiz", "Wizard", 5)
    const encounter = new Encounter([pc("Rule Wiz"), monster("Rule Rat")])
    castSpell(encounter, { caster: "Rule Wiz", spell: "Fire Bolt", targets: ["Rule Rat"] })
    assert.throws(() => castSpell(encounter, { caster: "Rule Wiz", spell: "Fire Bolt", targets: ["Rule Rat"] }), /already used its action/)
  })

  test("a downed caster can't cast, and spends nothing trying", () => {
    caster("Down Cleric", "Cleric", 1, { hp: 0, conditions: [{ name: "Unconscious" }] })
    assert.throws(() => castSpell(null, { caster: "Down Cleric", spell: "Cure Wounds", targets: ["Down Cleric"] }), /can't cast/)
    assert.equal(loadOrThrow("Down Cleric").getResource(slotResourceName(1))?.current, 2)
  })

  test("concentration ends on a rest, on incapacitation, and at 0 HP", () => {
    const cleric = caster("End Cleric", "Cleric", 3)
    cleric.concentration = "Bless"
    cleric.shortRest()
    assert.equal(cleric.concentration, undefined)
    cleric.concentration = "Bless"
    cleric.addCondition("Stunned")
    assert.equal(cleric.concentration, undefined)
    cleric.removeCondition("Stunned")
    cleric.concentration = "Bless"
    cleric.takeDamage(500)
    assert.match(cleric.concentrationCheck ?? "", /drops to 0 HP and loses concentration on Bless/)
  })

  test("a Warlock casts with the pact slot's level by default, and only that level", () => {
    caster("Pact Lock", "Warlock", 5)
    const { line } = castSpell(null, { caster: "Pact Lock", spell: "Hex" })
    assert.match(line, /level 3 slot/)
    assert.throws(() => castSpell(null, { caster: "Pact Lock", spell: "Hex", slotLevel: 1 }), /Pact Magic slots are level 3/)
  })
})

describe("split and chosen damage types", () => {
  test("two-part spells deal both parts, scaled together where the spell says", () => {
    const cleric = caster("Split Cleric", "Cleric", 11)
    assert.deepEqual(prepareSpell(cleric, "Flame Strike").action.damage, ["5d6 fire", "5d6 radiant"])
    assert.deepEqual(prepareSpell(cleric, "Flame Strike", 6).action.damage, ["6d6 fire", "6d6 radiant"])
    const wizard = caster("Split Wiz", "Wizard", 17)
    assert.deepEqual(prepareSpell(wizard, "Ice Storm", 5).action.damage, ["3d10 bludgeoning", "4d6 cold"])
    assert.deepEqual(prepareSpell(wizard, "Ice Knife").action.damage, ["1d10 piercing"])
    assert.deepEqual(prepareSpell(wizard, "Prismatic Spray", undefined, "acid").action.damage, ["12d6 acid"])
  })

  test("a choice of type must be picked, and only from the spell's own", () => {
    const cleric = caster("Pick Cleric", "Cleric", 5)
    assert.throws(() => prepareSpell(cleric, "Spirit Guardians"), /radiant or necrotic damage: pass damageType/)
    assert.deepEqual(prepareSpell(cleric, "Spirit Guardians", undefined, "Necrotic").action.damage, ["3d8 necrotic"])
    assert.throws(() => prepareSpell(cleric, "Spirit Guardians", undefined, "fire"), /not fire/)
  })

  test("a cast Flame Strike rolls both parts against each target", () => {
    caster("Strike Cleric", "Cleric", 9)
    const encounter = new Encounter([pc("Strike Cleric"), monster("Strike Rat")])
    const { line } = castSpell(encounter, { caster: "Strike Cleric", spell: "Flame Strike", targets: ["Strike Rat"] })
    assert.match(line, /5d6.*\+.*5d6/)
  })
})

describe("spells on the sheet", () => {
  test("a non-caster casts a species spell with its own ability, free once per long rest", () => {
    const ned = caster("Sheet Rogue", "Rogue", 3)
    addSheetSpell(ned, { spell: "Hellish Rebuke", ability: "cha", source: "species", freeUses: 1 })
    addSheetSpell(ned, { spell: "Fire Bolt", ability: "cha", source: "species" })
    save(ned)
    assert.match(castSpell(null, { caster: "Sheet Rogue", spell: "Fire Bolt" }).line, /casts Fire Bolt/)
    assert.match(castSpell(null, { caster: "Sheet Rogue", spell: "Hellish Rebuke", freeCast: true }).line, /free cast.*0 free casts of Hellish Rebuke left/)
    assert.throws(() => castSpell(null, { caster: "Sheet Rogue", spell: "Hellish Rebuke", freeCast: true }), /no free casts of Hellish Rebuke left/)
    const after = loadOrThrow("Sheet Rogue")
    after.longRest()
    save(after)
    assert.match(castSpell(null, { caster: "Sheet Rogue", spell: "Hellish Rebuke", freeCast: true }).line, /free cast/)
  })

  test("an off-list spell on the sheet needs no override; a free cast spends no slot", () => {
    const fen = caster("Sheet Lock", "Warlock", 3)
    addSheetSpell(fen, { spell: "Shield", source: "feat", freeUses: 1 })
    save(fen)
    castSpell(null, { caster: "Sheet Lock", spell: "Shield", freeCast: true })
    assert.equal(loadOrThrow("Sheet Lock").getResource(slotResourceName(2))?.current, 2)
    assert.throws(() => castSpell(null, { caster: "Sheet Lock", spell: "Cure Wounds" }), /isn't on the Warlock spell list/)
  })

  test("a non-caster needs an ability; no free casts is refused; unrecorded spells only warn", () => {
    const rogue = caster("Sheet Plain", "Rogue", 3)
    assert.throws(() => addSheetSpell(rogue, { spell: "Fire Bolt" }), /no class spellcasting ability/)
    const cleric = caster("Sheet Cleric", "Cleric", 3)
    addSheetSpell(cleric, { spell: "Cure Wounds" })
    save(cleric)
    assert.throws(() => castSpell(null, { caster: "Sheet Cleric", spell: "Cure Wounds", freeCast: true }), /no free casts/)
    assert.match(castSpell(null, { caster: "Sheet Cleric", spell: "Bless" }).line, /isn't on Sheet Cleric's recorded spells/)
  })
})
