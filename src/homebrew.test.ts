import { describe, test, before, beforeEach, afterEach, mock } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"

// dataDir is read once at import and static imports run first, so point it at a throwaway folder
// before loading anything that reads it. These tests never touch the real data/.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-homebrew-"))
process.env.DND_MCP_DATA_DIR = tmp

const { addHomebrew, removeHomebrew } = await import("./homebrew.js")
const srd = await import("./srd.js")
const srd2024 = await import("./srd2024.js")
const { srdLookup } = await import("./catalog.js")
const { startEncounter, encounterAttack, assertMonsterNotInEncounter } = await import("./encounterService.js")
const { lootCreature, generateMagicItemLoot } = await import("./loot.js")
const { rollEncounter } = await import("./randomTables.js")
const { Campaign } = await import("./campaign.js")
const campaignStore = await import("./campaignStore.js")
const { Character } = await import("./character.js")
const { addItemFromCatalog, buildCharacterFromSRD, resolveLevelUp, withArmorRefresh } = await import("./characterBuilder.js")
const { resolvePersistedCharacterSizeCategory } = await import("./encounterService.js")
const characterStore = await import("./characterStore.js")

/** The Candle Golem from a Pinterest homebrew page (credit Noblecrumpet), transcribed. */
function candleGolem(overrides: Record<string, unknown> = {}) {
  return {
    name: "Candle Golem",
    size: "Large",
    type: "construct",
    alignment: "unaligned",
    armor_class: [{ type: "natural", value: 16 }],
    hit_points: 104,
    hit_dice: "11d10",
    speed: { walk: "20 ft." },
    strength: 20, dexterity: 9, constitution: 18, intelligence: 3, wisdom: 8, charisma: 1,
    challenge_rating: 8,
    xp: 3900,
    damage_immunities: ["fire", "poison", "psychic", "bludgeoning, piercing, and slashing from nonmagical weapons that aren't adamantine"],
    condition_immunities: [{ name: "Charmed" }, { name: "Exhaustion" }, { name: "Frightened" }, { name: "Paralyzed" }, { name: "Petrified" }, { name: "Poisoned" }],
    senses: { darkvision: "60 ft.", passive_perception: 9 },
    languages: "understands the languages of its creator but can't speak",
    special_abilities: [{ name: "Candleborn", desc: "If the golem would take fire damage, it instead heals..." }],
    actions: [
      { name: "Multiattack", desc: "The golem makes two slam attacks.", multiattack_type: "actions", actions: [{ action_name: "Slam", count: "2", type: "melee" }] },
      {
        name: "Slam",
        desc: "Melee Weapon Attack: +7 to hit, reach 5 ft., one target. Hit: 16 (2d10 + 5) bludgeoning damage and 4 (1d8) fire damage.",
        attack_bonus: 7,
        damage: [
          { damage_dice: "2d10+5", damage_type: { name: "Bludgeoning" } },
          { damage_dice: "1d8", damage_type: { name: "Fire" } },
        ],
      },
      {
        name: "Cone of Fire",
        desc: "Each creature in a 30-foot cone must make a DC 16 Dexterity saving throw, taking 22 (5d8) fire damage on a failed save, or half as much damage on a successful one.",
        dc: { dc_type: { name: "DEX" }, dc_value: 16, success_type: "half" },
        damage: [{ damage_dice: "5d8", damage_type: { name: "Fire" } }],
        usage: { type: "recharge on roll", dice: "1d6", min_value: 5 },
      },
    ],
    ...overrides,
  }
}

const waxblade = {
  name: "Waxblade",
  equipment_category: { name: "Weapon" },
  weapon_category: "Martial",
  weapon_range: "Melee",
  desc: "A sword of hardened wax that never melts.",
  cost: { quantity: 40, unit: "gp" },
  damage: { damage_dice: "1d8", damage_type: { name: "Slashing" } },
  mastery: { name: "Topple", desc: "On a hit, the target makes a Constitution save or falls Prone." },
}

const emberCharm = { name: "Ember Charm", rarity: { name: "Uncommon" }, desc: "Warm to the touch." }

beforeEach(() => fs.rmSync(path.join(tmp, "homebrew"), { recursive: true, force: true }))

describe("adding homebrew", () => {
  test("the Candle Golem saves, and its stat block keeps every action detail", () => {
    addHomebrew("monster", candleGolem())
    const block = srd.monsterStatBlock(srd.findMonsterExact("Candle Golem"))
    assert.equal(block.ac, 16)
    assert.equal(block.hp, 104)
    const slam = block.actions.find(a => a.name === "Slam")!
    assert.equal(slam.toHit, 7)
    assert.deepEqual(slam.damage, ["2d10+5 bludgeoning", "1d8 fire"])
    const cone = block.actions.find(a => a.name === "Cone of Fire")!
    assert.deepEqual(cone.dc, { ability: "dex", value: 16, onSave: "half" })
    assert.equal(cone.usage, "recharge 5-6")
  })

  test("optional fields default to empty, so the stat block never meets a missing array", () => {
    const { proficiencies, senses, languages, special_abilities, ...bare } = candleGolem()
    void proficiencies, senses, languages, special_abilities
    addHomebrew("monster", { ...bare, damage_immunities: undefined, condition_immunities: undefined })
    const block = srd.monsterStatBlock(srd.findMonsterExact("Candle Golem"))
    assert.deepEqual(block.reactions, [])
    assert.deepEqual(block.conditionImmunities, [])
  })

  test("an SRD name is rejected, naming the SRD entry", () => {
    assert.throws(() => addHomebrew("monster", candleGolem({ name: "Stone Golem" })), /already an SRD entry \(srd\/monsters\)/)
    assert.throws(() => addHomebrew("weapon", { ...waxblade, name: "Longsword" }), /already an SRD entry/)
  })

  test("an SRD entry whose file isn't named after it is still refused", () => {
    assert.throws(() => addHomebrew("weapon", { ...waxblade, name: "Ball bearings (bag of 1,000)" }), /already an SRD entry/)
  })

  test("a magic item can't take an SRD weapon or armor name", () => {
    assert.throws(() => addHomebrew("weapon", { ...waxblade, name: "Longsword", rarity: { name: "Rare" } }), /already an SRD entry/)
    assert.throws(() => addHomebrew("item", { name: "Chain Mail", rarity: { name: "Rare" } }), /already an SRD entry/)
  })

  test("a misread dice string is rejected with its field path, and nothing is saved", () => {
    const golem = candleGolem()
    golem.actions[1].damage![0].damage_dice = "2d1O+5"
    assert.throws(() => addHomebrew("monster", golem), /actions\.1\.damage\.0\.damage_dice: invalid dice notation "2d1O\+5"/)
    assert.equal(fs.existsSync(path.join(tmp, "homebrew", "monsters", "candle-golem.json")), false)
  })

  test("flat damage like the SRD's \"1 piercing\" is accepted; hit dice still need dice", () => {
    addHomebrew("weapon", { ...waxblade, name: "Wax Pin", damage: { damage_dice: "1", damage_type: { name: "Piercing" } } })
    assert.throws(() => addHomebrew("monster", candleGolem({ hit_dice: "104" })), /hit_dice: invalid dice notation/)
  })

  test("a monster's xp and an item's cost are capped", () => {
    assert.throws(() => addHomebrew("monster", candleGolem({ xp: 155_001 })), /xp/)
    assert.throws(() => addHomebrew("item", { name: "Gilded Brick", cost: { quantity: 50_001, unit: "gp" } }), /at most 50000 gp/)
    assert.throws(() => addHomebrew("item", { name: "Gilded Brick", cost: { quantity: 5_000_001, unit: "cp" } }), /at most 50000 gp/)
    assert.equal(fs.existsSync(path.join(tmp, "homebrew", "equipment", "gilded-brick.json")), false)
  })

  test("a saving_throws key is refused, pointing at proficiencies, where saves are read", () => {
    assert.throws(() => addHomebrew("monster", candleGolem({ saving_throws: { con: 6 } })), /saving_throws: put saves in proficiencies/)
  })

  test("one unreadable homebrew file is skipped instead of breaking lookups and lists", () => {
    addHomebrew("monster", candleGolem())
    fs.writeFileSync(path.join(tmp, "homebrew", "monsters", "broken.json"), '{"name": "Broken"')
    assert.ok(srd.listMonsters().some(m => m.name === "Candle Golem"))
    assert.equal((srd.findMonster("candle golm") as { name: string }).name, "Candle Golem")
  })

  test("out-of-range numbers are rejected with their field path", () => {
    assert.throws(() => addHomebrew("monster", candleGolem({ challenge_rating: -1 })), /challenge_rating:/)
    assert.throws(() => addHomebrew("monster", candleGolem({ armor_class: [{ value: 0 }] })), /armor_class\.0\.value:/)
    assert.throws(() => addHomebrew("monster", candleGolem({ strength: 31 })), /strength:/)
  })

  test("re-adding an existing name needs replace", () => {
    addHomebrew("monster", candleGolem())
    assert.throws(() => addHomebrew("monster", candleGolem({ hit_points: 120 })), /already exists/)
    assert.equal(addHomebrew("monster", candleGolem({ hit_points: 120 }), true).replaced, true)
    assert.equal((srd.findMonsterExact("Candle Golem") as { hit_points: number }).hit_points, 120)
  })

  test("replace never overwrites a different kind with the same name", () => {
    addHomebrew("weapon", waxblade)
    const armor = { name: "Waxblade", armor_class: { base: 13, dex_bonus: true } }
    assert.throws(() => addHomebrew("armor", armor, true), /already a homebrew weapon/)
    assert.throws(() => addHomebrew("item", { name: "Waxblade" }, true), /already a homebrew weapon/)
    assert.equal((srdLookup("weapon", "Waxblade", "2024") as { homebrew: boolean }).homebrew, true)
    removeHomebrew("weapon", "Waxblade")
  })

  test("a weapon's damage dice must parse", () => {
    assert.throws(() => addHomebrew("weapon", { ...waxblade, damage: { damage_dice: "d8x", damage_type: { name: "Slashing" } } }), /weapon: damage\.damage_dice: invalid dice notation/)
  })

  test("a weapon keeps its 2024 Weapon Mastery, and its lookup shows it", () => {
    addHomebrew("weapon", waxblade)
    const entry = srdLookup("weapon", "Waxblade", "2024") as { mastery: { name: string }; homebrew: boolean }
    assert.equal(entry.mastery.name, "Topple")
    assert.equal(entry.homebrew, true)
  })

  test("a name with no letters or digits is rejected", () => {
    assert.throws(() => addHomebrew("monster", candleGolem({ name: "!!!" })), /usable name/)
  })
})

describe("removing homebrew", () => {
  test("removes a saved entry, and refuses an unknown name", () => {
    addHomebrew("monster", candleGolem())
    removeHomebrew("monster", "Candle Golem")
    assert.throws(() => srd.findMonsterExact("Candle Golem"))
    assert.throws(() => removeHomebrew("monster", "Candle Golem"), /No homebrew monster/)
  })

  test("removes a corrupt file readHomebrew skips", () => {
    const file = path.join(tmp, "homebrew", "equipment", "broken-wax.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, "{oops")
    removeHomebrew("item", "Broken Wax")
    assert.equal(fs.existsSync(file), false)
  })

  test("removes valid JSON that isn't an entry", () => {
    const file = path.join(tmp, "homebrew", "equipment", "odd-wax.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    for (const content of ["null", "[]", '{"equipment_category":{}}']) {
      fs.writeFileSync(file, content)
      removeHomebrew("item", "Odd Wax")
      assert.equal(fs.existsSync(file), false)
    }
  })

  test("a monster in the active encounter can't be removed or replaced", () => {
    addHomebrew("monster", candleGolem())
    const encounter = startEncounter(null, [{ name: "Golem", modifier: 0, monster: "Candle Golem" }])
    assert.throws(() => assertMonsterNotInEncounter(encounter, "candle golem"), /in the active encounter/)
    assert.doesNotThrow(() => assertMonsterNotInEncounter(encounter, "Goblin"))
    assert.doesNotThrow(() => assertMonsterNotInEncounter(null, "Candle Golem"))
  })
})

describe("readHomebrew's cache", () => {
  test("picks up replaces, hand edits and removals, and hands out copies", () => {
    const charm = () => srd.readHomebrew<{ name: string; desc?: string[] }>("magic-items").find(e => e.name === "Ember Charm")?.desc?.join(" ")
    addHomebrew("item", emberCharm)
    assert.equal(charm(), "Warm to the touch.")
    addHomebrew("item", { ...emberCharm, desc: "Hot." }, true)
    assert.equal(charm(), "Hot.")
    // An editor writing in place keeps the inode; the size and time still change.
    const file = path.join(tmp, "homebrew", "magic-items", "ember-charm.json")
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), desc: ["Scalding, now."] }))
    assert.equal(charm(), "Scalding, now.")
    srd.readHomebrew<{ name: string; desc: string[] }>("magic-items")[0].desc.push("changed by a caller")
    assert.equal(charm(), "Scalding, now.")
    removeHomebrew("item", "Ember Charm")
    assert.equal(charm(), undefined)
  })
})

describe("the SRD helpers serve homebrew", () => {
  before(() => fs.rmSync(path.join(tmp, "homebrew"), { recursive: true, force: true }))

  test("with no homebrew, lists match the cached SRD exactly", () => {
    assert.equal(srd.listMagicItems().length, 362)
    assert.equal(srd.listEquipment().length, 237)
    assert.equal(srd2024.listWeapons2024().length, 38)
    assert.equal(srd2024.listMagicItems2024().length, 760)
  })

  test("a homebrew monster is found, listed with its mark, and SRD names still win", () => {
    addHomebrew("monster", candleGolem())
    assert.equal((srd.findMonster("Candel Golem") as { name: string }).name, "Candle Golem")
    assert.deepEqual(srd.listMonsters().find(m => m.name === "Candle Golem"), { name: "Candle Golem", cr: 8, homebrew: true })
    assert.ok(srd.listMonsterXP().some(m => m.name === "Candle Golem"))
    assert.equal((srd.findMonster("goblin") as { name: string }).name, "Goblin")
    assert.equal((srdLookup("monster", "Candle Golem", "2014") as { name: string }).name, "Candle Golem")
  })

  test("homebrew items show up under both rulesets", () => {
    addHomebrew("item", emberCharm)
    addHomebrew("weapon", waxblade)
    assert.deepEqual(srd.listMagicItems().find(i => i.name === "Ember Charm"), { name: "Ember Charm", rarity: "Uncommon", homebrew: true })
    assert.deepEqual(srd2024.listMagicItems2024().find(i => i.name === "Ember Charm"), { name: "Ember Charm", rarity: "Uncommon", homebrew: true })
    assert.ok(srd2024.listWeapons2024().includes("Waxblade"))
    assert.ok(srd2024.listEquipment2024().some(e => e.name === "Waxblade" && e.homebrew))
    assert.equal((srd2024.findMagicItem2024("Ember Charm") as { name: string }).name, "Ember Charm")
  })

  test("a weapon lookup only considers homebrew weapons", () => {
    addHomebrew("armor", { name: "Waxplate", armor_class: { base: 13, dex_bonus: true }, desc: "Wax armor." })
    const found = (() => {
      try {
        return (srd2024.findWeapon2024("Waxplate") as { name: string }).name
      } catch {
        return null
      }
    })()
    assert.notEqual(found, "Waxplate")
  })
})

describe("playing with homebrew", () => {
  test("a Candle Golem fight: 104 HP, AC 16, and Cone of Fire is a DC 16 Dex save", () => {
    addHomebrew("monster", candleGolem())
    const encounter = startEncounter(null, [
      { name: "Golem", modifier: 0, monster: "Candle Golem" },
      { name: "Bandit", modifier: 0, monster: "Bandit" },
    ])
    const golem = encounter.combatantNamed("Golem")
    assert.equal(golem.hp, 104)
    assert.equal(golem.ac, 16)
    const outcome = encounterAttack(encounter, { attacker: "Golem", target: "Bandit", action: "Cone of Fire" })
    assert.equal(outcome.save?.ability, "dex")
    assert.equal(outcome.save?.dc, 16)
    assert.equal(outcome.save?.onSave, "half")
    assert.ok(outcome.damageTotal >= 0 && outcome.damageTotal <= 40)
  })

  test("a homebrew monster drops the homebrew weapon its attack is named after", () => {
    addHomebrew("weapon", waxblade)
    addHomebrew("monster", candleGolem({
      name: "Wax Knight",
      type: "humanoid",
      actions: [{ name: "Waxblade", desc: "Melee Weapon Attack: +5 to hit. Hit: 1d8+3 slashing.", attack_bonus: 5, damage: [{ damage_dice: "1d8+3", damage_type: { name: "Slashing" } }] }],
    }))
    assert.ok(lootCreature(srd.findMonsterExact("Wax Knight")).items.some(i => i.name === "Waxblade"))
  })

  test("roll_encounter can pick a homebrew monster", () => {
    addHomebrew("monster", candleGolem({ type: "candlekin" }))
    assert.equal(rollEncounter([5, 5, 5, 5], { type: "candlekin", difficulty: "hard" }).monster, "Candle Golem")
  })

  test("a homebrew weapon with a cost sells for half", () => {
    addHomebrew("weapon", waxblade)
    assert.equal(srd.resaleValueInGold("Waxblade"), 20)
  })

  test("homebrew is shared across campaigns", () => {
    campaignStore.save(new Campaign({ name: "Homebrew Test A" }))
    addHomebrew("monster", candleGolem())
    campaignStore.save(new Campaign({ name: "Homebrew Test B" }))
    assert.equal(campaignStore.getActiveName(), "Homebrew Test B")
    assert.equal((srdLookup("monster", "Candle Golem") as { name: string }).name, "Candle Golem")
  })
})

describe("homebrew armor", () => {
  const aegis = { name: "Auric Aegis", rarity: { name: "Rare" }, equipment_category: { name: "Armor" }, armor_category: "Heavy", armor_class: { base: 19, dex_bonus: false }, desc: "Arcane plate." }

  test("a homebrew magic armor with armor_class is found as armor and sets AC when worn", async () => {
    const { Character } = await import("./character.js")
    const { refreshArmorClass } = await import("./characterBuilder.js")
    addHomebrew("armor", aegis)
    assert.equal((srdLookup("armor", "Auric Aegis") as { ac_display: string }).ac_display, "19")
    assert.ok(srd2024.listArmorNames2024().includes("Auric Aegis"))
    const wizard = new Character({ name: "Homebrew Armor Wizard", abilityScores: { str: 15, dex: 14, con: 12, int: 16, wis: 10, cha: 8 }, maxHP: 8, ac: 12, characterClass: "Wizard" })
    wizard.addItem({ name: "Auric Aegis", slot: "armor", equipped: true })
    refreshArmorClass(wizard, "Auric Aegis")
    assert.equal(wizard.ac, 19)
    wizard.unequipItem("Auric Aegis")
    refreshArmorClass(wizard, "Auric Aegis")
    assert.equal(wizard.ac, 12)
  })

  test("armor_class with a dex cap becomes the matching ac_display; a bad armor_class is refused", () => {
    addHomebrew("armor", { name: "Wax Scale", armor_class: { base: 14, dex_bonus: true, max_bonus: 2 } })
    assert.equal((srd2024.findArmor2024("Wax Scale") as { ac_display: string }).ac_display, "14 + Dex modifier (max 2)")
    assert.throws(() => addHomebrew("armor", { name: "Wax Mail", armor_class: { base: 16 } }), /dex_bonus/)
  })

  test("base_armor: worn AC comes from the base; the entry isn't listed as armor itself", () => {
    addHomebrew("armor", { name: "Gilded Mail", rarity: { name: "Rare" }, base_armor: "Chain Mail", mechanics: { acBonus: 1, resistances: ["fire"] } })
    assert.deepEqual(srd2024.wornArmor("Gilded Mail"), { name: "Chain Mail", ac_display: "16", shield: false })
    assert.deepEqual(srd2024.itemMechanics("Gilded Mail"), { acBonus: 1, resistances: ["fire"] })
    assert.ok(!srd2024.listArmorNames2024().includes("Gilded Mail"))
    // A homebrew armor_class armor is a valid base too, but bases never chain, and a shield isn't one.
    addHomebrew("armor", { name: "Wax Scale", armor_class: { base: 14, dex_bonus: true, max_bonus: 2 } })
    addHomebrew("armor", { name: "Wax Scale Plus", base_armor: "Wax Scale" })
    assert.equal(srd2024.wornArmor("Wax Scale Plus")?.ac_display, "14 + Dex modifier (max 2)")
    assert.throws(() => addHomebrew("armor", { name: "Gilded Gilded", base_armor: "Gilded Mail" }), /base_armor: Base armor "Gilded Mail" not found/)
    assert.throws(() => addHomebrew("armor", { name: "Shield Mail", base_armor: "Shield" }), /base_armor:/)
    assert.throws(() => addHomebrew("armor", { name: "Both Mail", base_armor: "Chain Mail", armor_class: { base: 16, dex_bonus: false } }), /not both/)
  })

  test("neither armor_class nor base_armor: the base is picked per copy, and the entry still sorts as armor", () => {
    addHomebrew("armor", { name: "Wax Mail", rarity: { name: "Uncommon" } })
    assert.equal(srd2024.wornArmor("Wax Mail"), undefined)
    assert.equal(srd2024.wornArmor("Wax Mail", "Splint Armor")?.ac_display, "17")
    assert.throws(() => addHomebrew("item", { name: "Wax Mail" }, true), /already a homebrew armor/)
    assert.throws(() => addHomebrew("item", { name: "Wax Ring", base_armor: "Chain Mail" }), /base_armor: use kind: armor/)
    removeHomebrew("armor", "Wax Mail") // kindOf still reads it as armor
  })

  test("a homebrew shield is worn as a shield", () => {
    addHomebrew("armor", { name: "Wax Buckler", armor_category: "Shield", armor_class: { base: 2, dex_bonus: false } })
    assert.deepEqual(srd2024.wornArmor("Wax Buckler"), { name: "Wax Buckler", ac_display: "2", shield: true })
  })
})

describe("weapon attacks", () => {
  const hummingbird = {
    name: "Hummingbird",
    rarity: { name: "Artifact" },
    equipment_category: { name: "Weapon" },
    damage: { damage_dice: "1d8", damage_type: { name: "Piercing" } },
    extra_damage: [{ damage_dice: "5d10", damage_type: { name: "Thunder" } }],
    properties: [{ name: "Finesse" }],
  }
  afterEach(() => mock.restoreAll())

  test("weaponProfile reads SRD 2024 weapons and refuses a near-miss name", () => {
    assert.deepEqual(srd2024.weaponProfile("Rapier"), { name: "Rapier", damage: [{ dice: "1d8", type: "piercing" }], finesse: true, ranged: false, bonus: 0, mastery: { name: "Vex", weapon: "Rapier" } })
    assert.equal(srd2024.weaponProfile("Longbow").ranged, true)
    assert.throws(() => srd2024.weaponProfile("Rapie"), /closest is "Rapier"/)
  })

  test("a homebrew weapon on a base_weapon rolls the base's dice with its own bonus and extras", () => {
    addHomebrew("weapon", { name: "Moon Sickle", rarity: { name: "Uncommon" }, base_weapon: "Sickle", bonus: 1, extra_damage: [{ damage_dice: "1d6", vs: "Fiend" }] })
    assert.deepEqual(srd2024.weaponProfile("Moon Sickle"), {
      name: "Moon Sickle (Sickle)",
      damage: [{ dice: "1d4", type: "slashing" }, { dice: "1d6", type: "slashing", vs: "fiend" }],
      finesse: false,
      ranged: false,
      bonus: 1,
      mastery: { name: "Nick", weapon: "Sickle" },
    })
  })

  test("an any-sword weapon needs a baseWeapon per copy", () => {
    addHomebrew("weapon", { name: "Wyrmbane", rarity: { name: "Rare" }, extra_damage: [{ damage_dice: "3d6", vs: "dragon" }] })
    assert.throws(() => srd2024.weaponProfile("Wyrmbane"), /"Wyrmbane" has no damage dice of its own/)
    assert.deepEqual(srd2024.weaponProfile("Wyrmbane", { baseWeapon: "Greatsword" }).damage, [{ dice: "2d6", type: "slashing" }, { dice: "3d6", type: "slashing", vs: "dragon" }])
  })

  test("base_weapon can't come with damage, and must be a weapon with its own dice", () => {
    const sword = { damage_dice: "1d8", damage_type: { name: "Slashing" } }
    assert.throws(() => addHomebrew("weapon", { name: "Twinblade", base_weapon: "Longsword", damage: sword }), /base_weapon: give damage or base_weapon, not both/)
    assert.throws(() => addHomebrew("weapon", { name: "Twinblade", base_weapon: "Longswrd" }), /base_weapon: Base weapon "Longswrd" not found/)
  })

  test("a homebrew magic weapon rolls its dice with DEX for finesse, plus its extra thunder damage, in a fight", async () => {
    const { Character } = await import("./character.js")
    const characterStore = await import("./characterStore.js")
    addHomebrew("weapon", hummingbird)
    characterStore.save(new Character({ name: "Homebrew Weapon Duelist", abilityScores: { str: 10, dex: 18, con: 12, int: 10, wis: 10, cha: 10 }, maxHP: 30, ac: 15, characterClass: "Fighter" }))
    try {
      const encounter = startEncounter(null, [
        { name: "Homebrew Weapon Duelist", modifier: 0 },
        { name: "Dummy", modifier: 0, hp: 100, maxHp: 100, ac: 10 },
      ])
      mock.method(Math, "random", () => 0.5) // d20 11, d8 5, d10 6
      const outcome = encounterAttack(encounter, { attacker: "Homebrew Weapon Duelist", target: "Dummy", weapon: "Hummingbird" })
      assert.equal(outcome.damageTotal, 5 + 4 + 30) // 1d8 + DEX 4, then 5d10 thunder
      assert.equal(outcome.target.hp, 100 - 39)
      assert.match(outcome.line, /\(Hummingbird\).*\+ 30 .*thunder/)
    } finally {
      characterStore.deleteCharacter("Homebrew Weapon Duelist")
    }
  })
})

describe("per-kind homebrew tools", () => {
  const file = (folder: string, slug: string) => path.join(tmp, "homebrew", folder, `${slug}.json`)
  const saved = (folder: string, slug: string) => JSON.parse(fs.readFileSync(file(folder, slug), "utf8"))

  test("the kind sets the category, and a rarity makes it a magic item", () => {
    addHomebrew("weapon", { ...waxblade, equipment_category: undefined })
    assert.equal(saved("equipment", "waxblade").equipment_category.name, "Weapon")
    assert.equal(srd2024.weaponProfile("Waxblade").damage[0].dice, "1d8")
    addHomebrew("armor", { name: "Ember Plate", rarity: { name: "Rare" }, armor_class: { base: 18, dex_bonus: false } })
    assert.equal(saved("magic-items", "ember-plate").equipment_category.name, "Armor")
    addHomebrew("item", { name: "Wax Lantern", cost: { quantity: 5, unit: "gp" } })
    assert.equal(saved("equipment", "wax-lantern").equipment_category.name, "Adventuring Gear")
    assert.ok(srd.listEquipment().some(e => e.name === "Wax Lantern"))
    assert.ok(!srd2024.listWeapons2024().includes("Wax Lantern"))
    assert.ok(!srd2024.listArmorNames2024().includes("Wax Lantern"))
    assert.equal(saved("magic-items", "ember-plate").equipment_category.name, "Armor")
  })

  test("an item can't be a weapon or armor; those have their own tools", () => {
    assert.throws(() => addHomebrew("item", { name: "Wax Club", equipment_category: { name: "weapon" } }), /use kind: weapon/)
  })

  test("an SRD name is refused for each kind", () => {
    assert.throws(() => addHomebrew("armor", { name: "Plate Armor", armor_class: { base: 18, dex_bonus: false } }), /already an SRD entry/)
    assert.throws(() => addHomebrew("item", { name: "Bag of Holding", rarity: { name: "Uncommon" } }), /already an SRD entry/)
  })

  test("dice are trimmed, a monster's type is lowercased, and a recharge needs min_value", () => {
    const golem = candleGolem({ type: "Humanoid" })
    golem.actions[1].damage![0].damage_dice = " 2d10+5 "
    addHomebrew("monster", golem)
    const raw = saved("monsters", "candle-golem")
    assert.equal(raw.actions[1].damage[0].damage_dice, "2d10+5")
    assert.equal(raw.type, "humanoid")
    assert.ok(lootCreature(srd.findMonsterExact("Candle Golem")).gp > 0)
    const noMin = candleGolem({ name: "Wick Golem" })
    delete (noMin.actions[2] as { usage?: { min_value?: number } }).usage!.min_value
    assert.throws(() => addHomebrew("monster", noMin), /actions\.2\.usage\.min_value: a recharge needs min_value/)
  })

  test("replacing an entry with a new rarity moves it, so only one copy is left", () => {
    addHomebrew("weapon", waxblade)
    addHomebrew("weapon", { ...waxblade, rarity: { name: "Rare" } }, true)
    assert.equal(fs.existsSync(file("equipment", "waxblade")), false)
    assert.equal(saved("magic-items", "waxblade").rarity.name, "Rare")
    assert.throws(() => addHomebrew("item", { name: "Waxblade" }), /already a homebrew weapon/)
  })

  test("remove finds the entry in either folder, only for its own kind", () => {
    addHomebrew("weapon", { ...waxblade, rarity: { name: "Rare" } })
    addHomebrew("armor", { name: "Waxplate", armor_class: { base: 13, dex_bonus: true } })
    assert.throws(() => removeHomebrew("weapon", "Waxplate"), /No homebrew weapon/)
    removeHomebrew("weapon", "Waxblade")
    assert.equal(fs.existsSync(file("magic-items", "waxblade")), false)
    removeHomebrew("armor", "Waxplate")
  })

  test("a weapon saved before the per-kind tools can still be removed as a weapon", () => {
    fs.mkdirSync(path.join(tmp, "homebrew", "equipment"), { recursive: true })
    fs.writeFileSync(file("equipment", "old-blade"), JSON.stringify({ ...waxblade, name: "Old Blade", index: "old-blade", homebrew: true }))
    assert.equal(srd2024.weaponProfile("Old Blade").name, "Old Blade")
    removeHomebrew("weapon", "Old Blade")
    assert.equal(fs.existsSync(file("equipment", "old-blade")), false)
  })

  test("an item can't carry weapon damage or armor_class, nor armor weapon damage", () => {
    assert.throws(() => addHomebrew("item", { name: "Fire Stone", damage: "2d6 fire" }), /damage: use kind: weapon/)
    assert.throws(() => addHomebrew("item", { name: "Fire Stone", extra_damage: [] }), /extra_damage: use kind: weapon/)
    assert.throws(() => addHomebrew("item", { name: "Stone Skin", armor_class: 15 }), /armor_class: use kind: armor/)
    assert.throws(() => addHomebrew("armor", { name: "Spiked Wax", armor_class: { base: 13, dex_bonus: true }, damage: { damage_dice: "1d4", damage_type: { name: "Piercing" } } }), /damage: use kind: weapon/)
  })

  test("replace can't change an entry's kind", () => {
    addHomebrew("item", { name: "Glowstone" })
    assert.throws(() => addHomebrew("weapon", { ...waxblade, name: "Glowstone" }, true), /already a homebrew item.*remove_homebrew/)
    removeHomebrew("item", "Glowstone")
    addHomebrew("weapon", { ...waxblade, name: "Glowstone" })
    assert.equal(addHomebrew("weapon", { ...waxblade, name: "Glowstone" }, true).replaced, true)
  })

  test("a magic homebrew weapon is found and listed as a weapon", () => {
    addHomebrew("weapon", { ...waxblade, name: "Frostfang", rarity: { name: "Rare" } })
    assert.equal((srd2024.findWeapon2024("Frostfang") as { name: string }).name, "Frostfang")
    assert.ok(srd2024.listWeapons2024().includes("Frostfang"))
    assert.ok(srd2024.listMagicItems2024().some(i => i.name === "Frostfang"))
  })

  test("weapon_range must be Melee or Ranged; monster armor must be named", () => {
    assert.throws(() => addHomebrew("weapon", { ...waxblade, weapon_range: "ranged" }), /weapon_range:/)
    assert.throws(() => addHomebrew("monster", candleGolem({ armor_class: [{ value: 16, armor: ["Chain Mail"] }] })), /armor_class\.0\.armor\.0:/)
  })
})

describe("homebrew mechanics", () => {
  test("weapons and items carry checked mechanics, served as is by itemMechanics", () => {
    addHomebrew("item", { name: "Wax Amulet", rarity: { name: "Rare" }, mechanics: { slot: "accessory", savingThrowBonus: 1, abilityScores: { con: 19 }, charges: { max: 3 }, requires_attunement: true } })
    assert.deepEqual(srd2024.itemMechanics("Wax Amulet"), { slot: "accessory", savingThrowBonus: 1, abilityScores: { con: 19 }, charges: { max: 3 }, requires_attunement: true })
    assert.throws(() => addHomebrew("item", { name: "Wax Charm", mechanics: { resistances: ["Fire"] } }), /mechanics\.resistances\.0/)
    assert.throws(() => addHomebrew("weapon", { ...waxblade, name: "Wax Dagger", mechanics: { attackBonus: 9 } }), /mechanics\.attackBonus/)
    assert.throws(() => addHomebrew("item", { name: "Wax Charm", mechanics: { acbonus: 1 } }), /mechanics: Unrecognized key/)
    assert.equal(srd2024.itemMechanics("Wax Charm"), undefined)
  })
})

describe("adding a homebrew catalog item to a character", () => {
  const hero = () =>
    new Character({ name: "Wax Hero", abilityScores: { str: 16, dex: 14, con: 14, int: 10, wis: 10, cha: 10 }, maxHP: 20, ac: 12, level: 2, characterClass: "Fighter" })

  test("mechanics fill the copy, charges become one long-rest resource, the caller's values win", () => {
    addHomebrew("item", { name: "Wax Amulet", rarity: { name: "Rare" }, mechanics: { slot: "accessory", savingThrowBonus: 1, abilityScores: { con: 19 }, charges: { max: 3 }, requires_attunement: true } })
    const c = hero()
    const first = addItemFromCatalog(c, { name: "Wax Amulet", equipped: true })
    assert.deepEqual(first.fromCatalog, ["slot", "savingThrowBonus", "abilityScores", "charges"])
    assert.equal(c.maxHP, 24) // Con mod +2 -> +4: +2 x level 2
    assert.deepEqual(c.resources.map(r => [r.name, r.max, r.recharge]), [["Wax Amulet", 3, "longRest"]])
    const second = addItemFromCatalog(c, { name: "Wax Amulet", savingThrowBonus: 2 })
    assert.deepEqual(second.fromCatalog, ["slot", "abilityScores"])
    assert.equal(c.inventory[1].savingThrowBonus, 2)
    assert.equal(c.resources.length, 1)
  })

  test("a weapon gets no attack/damage bonus copied (read at attack time), but its other mechanics", () => {
    addHomebrew("weapon", { ...waxblade, name: "Wax Saber", mechanics: { slot: "weapon", attackBonus: 1, resistances: ["fire"] } })
    const c = hero()
    assert.deepEqual(addItemFromCatalog(c, { name: "Wax Saber" }).fromCatalog, ["slot", "resistances"])
    assert.equal(c.inventory[0].attackBonus, undefined)
  })

  test("homebrew armor on a base_armor wears that armor's AC, plus its acBonus", () => {
    addHomebrew("armor", { name: "Gilded Mail", rarity: { name: "Rare" }, base_armor: "Chain Mail", mechanics: { slot: "armor", acBonus: 1, resistances: ["fire"] } })
    const c = hero()
    withArmorRefresh(c, "Gilded Mail", () => addItemFromCatalog(c, { name: "Gilded Mail", equipped: true }))
    assert.deepEqual([c.ac, c.effectiveAC(), c.resistances()], [16, 17, ["fire"]])
  })
})

describe("homebrew subclasses", () => {
  const soulknife = {
    name: "Soulknife",
    subclass_of: { name: "Rogue" },
    features: [
      { name: "Psionic Power", desc: "Psionic Energy dice...", gained_at: [{ level: 3 }] },
      { name: "Psychic Blades", desc: "1d6 psychic...", gained_at: [{ level: 3 }] },
      { name: "Soul Blades", desc: "Homing Strikes...", gained_at: [{ level: 9 }] },
    ],
  }
  const rogue = () =>
    new Character({ name: "Knife", abilityScores: { str: 10, dex: 16, con: 14, int: 10, wis: 10, cha: 10 }, maxHP: 18, ac: 14, level: 2, characterClass: "Rogue" })

  test("saves in the 2024 shape, and lookups and lists serve it", () => {
    addHomebrew("subclass", soulknife)
    const found = srd2024.findSubclass2024("Soulknife") as { subclass_of: { name: string }; homebrew: boolean; features: Array<{ feature_type: string }> }
    assert.equal(found.subclass_of.name, "Rogue")
    assert.equal(found.homebrew, true)
    assert.equal(found.features[0].feature_type, "CLASS_LEVEL_FEATURE")
    assert.ok(srd2024.listSubclasses2024().includes("Soulknife"))
    assert.ok(srd2024.listSubclasses2024().includes("Thief"))
  })

  test("level-up takes it at the class's subclass level and lists its features by level", () => {
    addHomebrew("subclass", soulknife)
    const c = rogue()
    const result = resolveLevelUp(c, { roll: false, subclass: "Soulknife" })
    assert.equal(c.subclass, "Soulknife")
    assert.ok(result.newLevelFeatures.includes("Psychic Blades"))
    assert.ok(!result.newLevelFeatures.includes("Soul Blades"))
  })

  test("a subclass taken after the grant level lists its later features on later level-ups", () => {
    addHomebrew("subclass", soulknife)
    const c = rogue()
    c.level = 7
    resolveLevelUp(c, { roll: false, subclass: "Soulknife" }) // -> 8
    assert.ok(resolveLevelUp(c, { roll: false }).newLevelFeatures.includes("Soul Blades")) // -> 9
  })

  test("an unknown parent class and an SRD subclass name are refused", () => {
    assert.throws(() => addHomebrew("subclass", { ...soulknife, name: "Odd", subclass_of: { name: "Artificer" } }), /subclass_of\.name: must be one of/)
    assert.throws(() => addHomebrew("subclass", { ...soulknife, name: "Thief" }), /already an SRD entry/)
  })

  test("a subclass a saved character has can't be removed", () => {
    addHomebrew("subclass", soulknife)
    const c = rogue()
    c.subclass = "Soulknife"
    characterStore.save(c)
    assert.throws(() => removeHomebrew("subclass", "Soulknife"), /still the subclass of Knife/)
    assert.throws(() => addHomebrew("subclass", { ...soulknife, subclass_of: { name: "Fighter" } }, true), /can't move from Rogue to Fighter/)
    addHomebrew("subclass", { ...soulknife, desc: "Same class, new text." }, true)
    characterStore.deleteCharacter("Knife")
    removeHomebrew("subclass", "Soulknife")
    assert.ok(!srd2024.listSubclasses2024().includes("Soulknife"))
  })
})

describe("homebrew species", () => {
  const mossling = {
    name: "Mossling",
    traits: [
      { name: "Size", desc: "Medium (about 6-8 feet tall)" },
      { name: "Speed", desc: "30 feet" },
      { name: "Fade", desc: "Bonus action: invisible until your next turn. PB uses per long rest." },
      { name: "Powerful Build", desc: "Your Hit Point maximum increases by 1, and it increases by 1 again whenever you gain a level." },
    ],
  }
  const build = () =>
    buildCharacterFromSRD({
      name: "Big", species: "Mossling", class: "Fighter", background: "Acolyte",
      abilityScores: { str: 10, dex: 14, con: 14, int: 10, wis: 12, cha: 8 }, abilityScoreIncrease: { int: 2, wis: 1 },
      skillProficiencies: ["Athletics", "Perception"], classEquipmentChoice: "B", backgroundEquipmentChoice: "A",
    })

  test("creation reads its speed, HP trait and size; lookups and lists serve it", () => {
    addHomebrew("species", mossling)
    const built = build()
    assert.equal(built.race, "Mossling")
    assert.equal(built.speed, 30)
    assert.equal(built.maxHP, 10 + 2 + 1) // d10 + CON + Powerful Build
    assert.ok(built.traits?.some(t => t.name === "Fade"))
    assert.ok(srd2024.listSpecies2024().includes("Mossling"))
    assert.equal(resolvePersistedCharacterSizeCategory("Mossling"), "Medium")
  })

  test("level-up adds its per-level HP", () => {
    addHomebrew("species", mossling)
    const c = new Character(build())
    assert.equal(resolveLevelUp(c, { roll: false }).hpGained, 6 + 2 + 1)
  })

  test("a freeform race no species file describes levels up without species HP instead of failing", () => {
    const c = new Character({ name: "Free", abilityScores: { str: 10, dex: 14, con: 14, int: 10, wis: 10, cha: 10 }, maxHP: 12, ac: 14, level: 1, characterClass: "Fighter", race: "Half-Elf" })
    assert.equal(resolveLevelUp(c, { roll: false }).hpGained, 6 + 2)
  })

  test("a species needs parseable Size and Speed traits, and can't take an SRD name", () => {
    assert.throws(() => addHomebrew("species", { name: "Odd", traits: [{ name: "Size", desc: "Medium" }, { name: "Speed", desc: "fast" }] }), /traits\.1\.desc: Could not parse speed/)
    assert.throws(() => addHomebrew("species", { name: "Odd", traits: [{ name: "Speed", desc: "30 feet" }, { name: "Flight", desc: "..." }] }), /needs a "Size" trait/)
    assert.throws(() => addHomebrew("species", { ...mossling, name: "Dwarf" }), /already an SRD entry/)
  })

  test("a species a saved character has can't be removed", () => {
    addHomebrew("species", mossling)
    characterStore.save(new Character(build()))
    assert.throws(() => removeHomebrew("species", "Mossling"), /still the species of Big/)
    characterStore.deleteCharacter("Big")
    removeHomebrew("species", "Mossling")
    assert.ok(!srd2024.listSpecies2024().includes("Mossling"))
  })
})

describe("homebrew backgrounds", () => {
  const icefisher = {
    name: "Ice Fisher",
    benefits: [
      { type: "ability_score", name: "Ability Scores", desc: "Strength, Constitution, Wisdom" },
      { type: "skill_proficiency", name: "Skill Proficiencies", desc: "Athletics and Survival" },
      { type: "tool_proficiency", name: "Tool Proficiency", desc: "Woodcarver's Tools" },
      { type: "feat", name: "Feat", desc: "Tough" },
      { type: "equipment", name: "Equipment", desc: "Choose A or B: (A) Fishing Tackle, Traveler's Clothes, 20 GP; or (B) 50 GP" },
    ],
  }
  const build = (background: string) =>
    buildCharacterFromSRD({
      name: "Fisher", species: "Human", class: "Fighter", background,
      abilityScores: { str: 14, dex: 12, con: 14, int: 10, wis: 12, cha: 8 }, abilityScoreIncrease: { str: 2, con: 1 },
      skillProficiencies: ["Intimidation", "Perception"], classEquipmentChoice: "B", backgroundEquipmentChoice: "A",
    })

  test("creation reads its abilities, skills, feat and gear; lists serve it", () => {
    addHomebrew("background", icefisher)
    const built = build("Ice Fisher")
    assert.equal(built.background, "Ice Fisher")
    assert.equal(built.backgroundFeat, "Tough")
    assert.equal(built.abilityScores.str, 16)
    assert.ok(built.proficiencies?.includes("Survival"))
    assert.ok(srd2024.listBackgrounds2024().includes("Ice Fisher"))
  })

  test("a feat the SRD lacks is kept by name, not swapped for a similar SRD feat", () => {
    addHomebrew("background", { ...icefisher, benefits: icefisher.benefits.map(b => (b.type === "feat" ? { ...b, desc: "Toughest" } : b)) })
    assert.equal(build("Ice Fisher").backgroundFeat, "Toughest")
  })

  test("a background needs one of each benefit, three abilities and an A/B gear choice", () => {
    const without = (type: string) => icefisher.benefits.filter(b => b.type !== type)
    assert.throws(() => addHomebrew("background", { ...icefisher, benefits: without("feat") }), /exactly one "feat"/)
    assert.throws(() => addHomebrew("background", { ...icefisher, benefits: [...without("ability_score"), { type: "ability_score", name: "A", desc: "Strength, Wisdom" }] }), /three different abilities/)
    assert.throws(() => addHomebrew("background", { ...icefisher, benefits: [...without("equipment"), { type: "equipment", name: "E", desc: "a fishing rod" }] }), /Could not parse equipment/)
    assert.throws(() => addHomebrew("background", { ...icefisher, name: "Soldier" }), /already an SRD entry/)
  })
})

describe("magic loot blends homebrew with the SRD", () => {
  beforeEach(() => addHomebrew("item", emberCharm))
  /** Plays back the given rolls, then 0. */
  const rolls = (...values: number[]) => () => values.shift() ?? 0

  // Level 1: Common 60, Uncommon 40 -- 0.9 lands on Uncommon, 0.1 on Common.
  test("when both have the rarity, the side roll picks homebrew below the share and the SRD above it", () => {
    assert.deepEqual(generateMagicItemLoot(1, "2024", rolls(0.9, 0.1)), { name: "Ember Charm", rarity: "Uncommon", ruleset: "2024", homebrew: true })
    const srdPick = generateMagicItemLoot(1, "2024", rolls(0.9, 0.9))
    assert.equal(srdPick.homebrew, undefined)
    assert.notEqual(srdPick.name, "Ember Charm")
  })

  test("a rarity homebrew lacks still comes from the SRD", () => {
    assert.deepEqual(generateMagicItemLoot(1, "2024", rolls(0.1, 0.1)), { name: "Potion of Climbing", rarity: "Common", ruleset: "2024" })
  })

  test("a homebrew magic item found on a body keeps its homebrew mark", () => {
    const values = [0, 0.9, 0.1] // magic-item chance, Uncommon at level 1, homebrew side
    mock.method(Math, "random", () => values.shift() ?? 0)
    try {
      const magic = lootCreature(srd.findMonster("bandit")).items.filter(i => i.rarity)
      assert.deepEqual(magic, [{ name: "Ember Charm", rarity: "Uncommon", ruleset: "2024", homebrew: true }])
    } finally {
      mock.restoreAll()
    }
  })

  test("a family listed once per base weapon is picked like any other family", () => {
    // 0.99 lands on Legendary at level 17; before family picks, Holy Avenger and Defender were 64% of these.
    const names = Array.from({ length: 300 }, () => generateMagicItemLoot(17, "2024", rolls(0.99, Math.random(), Math.random())).name)
    const bigTwo = names.filter(n => /^(Holy Avenger|Defender)\b/.test(n)).length
    assert.ok(bigTwo < 60, `${bigTwo}/300 were Holy Avenger or Defender`)
  })
})

describe("homebrew feats and spells", () => {
  test("homebrew feat integrates with srd2024 lookup, list, half-feat detection, and removal", () => {
    addHomebrew("feat", {
      name: "Frostborn Resilience",
      type: "General",
      prerequisite: "Level 4+",
      has_prerequisite: true,
      desc: "You shrug off winter's bite.",
      benefits: [
        { desc: "Ability Score Increase. Increase your Constitution score by 1, to a maximum of 20." },
        { desc: "You gain Resistance to Cold damage." },
      ],
    })
    const looked = srdLookup("feat", "Frostborn Resilience") as { name: string; homebrew?: boolean; type: string }
    assert.equal(looked.name, "Frostborn Resilience")
    assert.equal(looked.homebrew, true)
    assert.ok(srd2024.listFeats2024().includes("Frostborn Resilience"))
    const inc = srd2024.parseFeatAbilityIncrease(
      (srd2024.findFeat2024("Frostborn Resilience") as { benefits: Array<{ desc: string }> }).benefits,
    )
    assert.deepEqual(inc?.abilities, ["con"])
    assert.throws(() => addHomebrew("feat", { name: "Alert", type: "Origin", benefits: [{ desc: "Dup" }] }), /already an SRD entry/)
    removeHomebrew("feat", "Frostborn Resilience")
    assert.ok(!srd2024.listFeats2024().includes("Frostborn Resilience"))
  })

  test("homebrew spell integrates with srd2024 lookup, class lists, prepareSpell, and validation", async () => {
    const { prepareSpell } = await import("./spellcasting.js")
    addHomebrew("spell", {
      name: "Frostbolt Volley",
      level: 1,
      school: { name: "Evocation" },
      classes: [{ name: "Wizard" }, { name: "Sorcerer" }],
      casting_time: "action",
      range_text: "60 feet",
      range: 60,
      verbal: true,
      somatic: true,
      duration: "instantaneous",
      desc: "A shard of ice lances out. Make a ranged spell attack; on a hit, the target takes 2d8 Cold damage.",
      higher_level: "Damage increases by 1d8 per slot level above 1.",
      attack_roll: true,
      damage_roll: "2d8",
      damage_types: ["cold"],
      casting_options: [{ type: "slot_level_2", damage_roll: "3d8" }],
    })
    const looked = srdLookup("spell", "Frostbolt Volley") as { name: string; homebrew?: boolean }
    assert.equal(looked.name, "Frostbolt Volley")
    assert.equal(looked.homebrew, true)
    assert.ok(srd2024.listSpells2024().includes("Frostbolt Volley"))
    assert.ok(srd2024.classSpells2024("Wizard", 1).includes("Frostbolt Volley"))
    const wiz = new Character({
      name: "SpellTester",
      characterClass: "Wizard",
      level: 3,
      abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
      maxHP: 18,
      ac: 12,
    })
    const prepared = prepareSpell(wiz, "Frostbolt Volley", 2)
    assert.deepEqual(prepared.action.damage, ["3d8 cold"])
    assert.equal(prepared.action.toHit, 5)
    assert.equal(prepared.offList, false)
    assert.throws(() => addHomebrew("spell", { name: "Fireball", level: 3, school: { name: "Evocation" }, desc: "Dup" }), /already an SRD entry/)
    assert.throws(() => addHomebrew("spell", { name: "Bad Class Spell", level: 1, school: { name: "Evocation" }, classes: [{ name: "Death Knight" }], desc: "Invalid class" }), /not a recognized 2024 class/)
    removeHomebrew("spell", "Frostbolt Volley")
    assert.ok(!srd2024.listSpells2024().includes("Frostbolt Volley"))
  })

  test("local overrides/monsters takes precedence over 2014 SRD monsters without duplicating lists", () => {
    const ovDir = path.join(srd.overridesDir, "monsters")
    fs.mkdirSync(ovDir, { recursive: true })
    try {
      const baseCount = srd.listMonsters().length
      const aboleth2025 = {
        ...(srd.findMonsterExact("Aboleth") as Record<string, unknown>),
        hit_points: 150,
        challenge_rating: 10,
        xp: 5900,
      }
      fs.writeFileSync(path.join(ovDir, "aboleth.json"), JSON.stringify(aboleth2025, null, 2))
      assert.equal(srd.monsterStatBlock(srd.findMonsterExact("Aboleth")).hp, 150)
      assert.equal(srd.monsterStatBlock(srd.findMonster("aboleth")).hp, 150)
      assert.equal(srd.listMonsters().length, baseCount)
      assert.equal(srd.listMonsterXP().filter(m => m.name === "Aboleth").length, 1)
    } finally {
      fs.rmSync(srd.overridesDir, { recursive: true, force: true })
    }
  })

  test("homebrew traps, hazards, and lore glossary integrate with srd_lookup/srd_list and lore_list/lore_find", async () => {
    const { loreFind, loreList, srdList } = await import("./catalog.js")
    addHomebrew("trap", {
      name: "Spiked Pit",
      severity: "Deadly Trap (Levels 1–4)",
      trigger: "A creature moves onto the pit cover",
      duration: "Instantaneous",
      desc: "The cover gives way and the target falls 10 feet onto iron spikes.",
      detect_and_disarm: "DC 15 Perception to spot; wedge open with an Iron Spike.",
    })
    addHomebrew("hazard", {
      name: "Green Slime",
      severity: "Deadly Hazard (Levels 1–4)",
      desc: "Acidic slime clings to walls and ceilings, dealing 1d10 Acid damage.",
    })
    addHomebrew("glossary", {
      name: "Elminster",
      description: "The Sage of Shadowdale and Chosen of Mystra.",
      source: "DMG 2024",
    })
    assert.equal((srdLookup("trap", "spiked pit") as { name: string }).name, "Spiked Pit")
    assert.ok((srdList("trap").entries as string[]).includes("Spiked Pit"))
    assert.equal((srdLookup("hazard", "green slime") as { name: string }).name, "Green Slime")
    assert.ok((srdList("hazard").entries as string[]).includes("Green Slime"))
    assert.equal((loreFind("glossary", "elminstr") as { name: string }).name, "Elminster")
    assert.equal(loreList("glossary").total, 1)
    removeHomebrew("trap", "Spiked Pit")
    removeHomebrew("hazard", "Green Slime")
    removeHomebrew("glossary", "Elminster")
    assert.equal(srdList("trap").total, 0)
    assert.equal(loreList("glossary").total, 0)
  })
})
