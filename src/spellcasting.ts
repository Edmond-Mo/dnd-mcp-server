/**
 * Spellcasting from the 2024 SRD: spell slots as long/short-rest resources on the sheet, and a
 * spell turned into what the encounter tools already resolve (an attack with to-hit and damage, or
 * a save with a DC). No MCP/transport imports; cast_spell's orchestration lives in encounterService.
 */
import { type Ability, type Character, type Resource, type SheetSpell } from "./character.js"
import { exactName, srdSlugify, type MonsterAction } from "./srd.js"
import { classSpells2024, findClass2024, findSpell2024 } from "./srd2024.js"
import { pickDistinct, type Rng } from "./dice.js"

/** Slots per spell level (index 0 = level 1) for a full caster at each class level; a half caster reads it at ceil(level / 2). */
const FULL_CASTER_SLOTS: number[][] = [
  [2],
  [3],
  [4, 2],
  [4, 3],
  [4, 3, 2],
  [4, 3, 3],
  [4, 3, 3, 1],
  [4, 3, 3, 2],
  [4, 3, 3, 3, 1],
  [4, 3, 3, 3, 2],
  [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 2, 1, 1],
]

const CASTING_ABILITY: Record<string, Ability> = {
  bard: "cha",
  cleric: "wis",
  druid: "wis",
  paladin: "cha",
  ranger: "wis",
  sorcerer: "cha",
  warlock: "cha",
  wizard: "int",
}

export const slotResourceName = (level: number) => `Spell slots (level ${level})`
const SLOT_RESOURCE_RE = /^Spell slots \(level (\d)\)$/

interface ClassData {
  caster_type?: string
  features: Array<{ name: string; data_for_class_table?: Array<{ level: number; column_value: string }> }>
}

/** The class's value in a class-table column at this level (the latest row at or below it). */
function tableValue(classData: ClassData, column: string, level: number): string | undefined {
  const rows = classData.features.find(f => f.name === column)?.data_for_class_table ?? []
  return rows.filter(r => r.level <= level).sort((a, b) => b.level - a.level)[0]?.column_value
}

/**
 * A caster's spells, rolled from its class list: as many cantrips and prepared spells as its class
 * table gives at its level, the prepared ones from every spell level it has slots for (none for a
 * non-caster). Subclass always-prepared spells are not included.
 */
export function rollSpells(character: Character, rng: Rng = Math.random): string[] {
  const className = character.characterClass
  if (!className) return []
  const classData = findClass2024(className) as ClassData
  const level = character.level ?? 1
  const count = (column: string) => Number(tableValue(classData, column, level) ?? 0)
  const maxSlot = Math.max(0, ...spellSlotsFor(character).slots.keys())
  const leveled = Array.from({ length: maxSlot }, (_, i) => classSpells2024(className, i + 1)).flat()
  return [
    ...pickDistinct(classSpells2024(className, 0), count("Cantrips"), rng),
    ...pickDistinct(leveled, count("Prepared Spells"), rng),
  ]
}

/** A character's slots by spell level, and when they come back; empty for a non-caster or an unknown class. */
export function spellSlotsFor(character: Character): { slots: Map<number, number>; recharge: "longRest" | "both" } {
  const slots = new Map<number, number>()
  const level = character.level ?? 1
  let classData: ClassData
  try {
    classData = findClass2024(character.characterClass ?? "") as ClassData
  } catch {
    return { slots, recharge: "longRest" }
  }
  if (classData.caster_type === "PACT") {
    // Pact Magic: a few slots, all of one level, back on a short or long rest.
    const count = Number(tableValue(classData, "Spell Slots", level))
    const slotLevel = Number.parseInt(tableValue(classData, "Slot Level", level) ?? "", 10)
    if (count > 0 && slotLevel > 0) slots.set(slotLevel, count)
    return { slots, recharge: "both" }
  }
  const casterLevel = classData.caster_type === "FULL" ? level : classData.caster_type === "HALF" ? Math.ceil(level / 2) : 0
  FULL_CASTER_SLOTS[casterLevel - 1]?.forEach((count, i) => slots.set(i + 1, count))
  return { slots, recharge: "longRest" }
}

/**
 * Brings the sheet's slot resources in line with the class and level: new levels' slots arrive
 * full, a grown pool gains the difference, and slot levels the character no longer has are removed.
 */
export function syncSpellSlots(character: Character): void {
  const { slots, recharge } = spellSlotsFor(character)
  character.resources = character.resources.filter(r => {
    const match = SLOT_RESOURCE_RE.exec(r.name)
    return !match || slots.has(Number(match[1]))
  })
  for (const [level, max] of slots) {
    const existing = character.getResource(slotResourceName(level))
    if (existing) {
      existing.current = Math.max(0, Math.min(max, existing.current + max - existing.max))
      existing.max = max
      existing.recharge = recharge
    } else {
      character.addResource(slotResourceName(level), max, recharge)
    }
  }
}

/**
 * Damage the cache's single damage_roll gets wrong: spells dealing two amounts at once (the second
 * scales with the first unless fixed), Ice Knife's hit (its cold burst is a separate save the DM
 * resolves), and the Prismatic spells' 12d6 (the cache has the colour roll's 1d8).
 */
const SPELL_DAMAGE_FIXES: Record<string, { dice?: string; type?: string; types?: string[]; second?: (dice: string) => string; heal?: (slot: number) => string }> = {
  "Flame Strike": { second: dice => `${dice} radiant` },
  "Meteor Swarm": { second: dice => `${dice} bludgeoning` },
  "Ice Storm": { second: () => "4d6 cold" },
  "Ice Knife": { type: "piercing" },
  "Prismatic Spray": { dice: "12d6" },
  "Prismatic Wall": { dice: "12d6" },
  // The cache lists no damage types or healing for these; taken from each spell's text.
  "Chromatic Orb": { types: ["acid", "cold", "fire", "lightning", "poison", "thunder"] },
  "Dragon's Breath": { types: ["acid", "cold", "fire", "lightning", "poison"] },
  "Sorcerous Burst": { types: ["acid", "cold", "fire", "lightning", "poison", "psychic", "thunder"] },
  "Heal": { heal: slot => String(70 + 10 * (slot - 6)) },
  // "all": castSpell heals the target to its maximum.
  "Power Word Heal": { heal: () => "all" },
}

interface SpellData {
  name: string
  level: number
  desc: string
  casting_time: string
  concentration: boolean
  attack_roll: boolean
  saving_throw_ability: string
  damage_roll: string
  damage_types: string[]
  casting_options: Array<{ type: string; damage_roll: string | null }>
  classes: Array<{ name: string }>
  range?: number
  shape_type?: string | null
  shape_size?: number | null
}

export interface PreparedSpell {
  name: string
  level: number
  /** The slot it's cast with; 0 for a cantrip. */
  slotLevel: number
  castingTime: "action" | "bonus" | "reaction" | "long"
  concentration: boolean
  /** What encounterAttack resolves per target: toHit for a spell attack, dc for a save, damage dice with their type. */
  action: MonsterAction
  /** Healing dice per target, e.g. "2d8+3" or a flat "70", for a spell that restores hit points; "all" heals to full. */
  healing?: string
  attackBonus: number
  saveDC: number
  /** Spell range in feet (when numeric). */
  rangeFt?: number
  /** Default AoE template shape & size derived from the 2024 spell data (for Battle Map grid targeting). */
  aoeShape?: "circle" | "cone" | "line" | "cube"
  aoeSizeFt?: number
  /** The spell isn't on the caster's class list or sheet (allowed only with dmOverride). */
  offList: boolean
  /** The sheet's entry for this spell, if it has one. */
  sheet?: SheetSpell
}

/** character_spell: records an exact SRD spell on the sheet, with its own ability and free uses if a feature grants them. */
export function addSheetSpell(
  character: Character,
  input: { spell: string; ability?: Ability; source?: SheetSpell["source"]; freeUses?: number; recharge?: Resource["recharge"] },
): SheetSpell {
  const { name } = exactName(findSpell2024(input.spell) as SpellData, input.spell, "SRD 2024 spell")
  if (!input.ability && !CASTING_ABILITY[character.characterClass?.toLowerCase() ?? ""]) {
    throw new Error(`${character.name} has no class spellcasting ability: give ${name} the ability its feature names (e.g. "cha").`)
  }
  character.addSpell({ name, ...(input.ability ? { ability: input.ability } : {}), ...(input.source ? { source: input.source } : {}) }, input.freeUses, input.recharge)
  return character.spells.find(s => s.name === name)!
}

/**
 * Reads a spell for this caster at this slot level: dice scaled by slot (or by character level for
 * a cantrip), spell attack bonus and save DC from the class's casting ability.
 */
export function prepareSpell(character: Character, spellName: string, slotLevel?: number, damageType?: string): PreparedSpell {
  const spell = exactName(findSpell2024(spellName) as SpellData, spellName, "SRD 2024 spell")
  const className = character.characterClass?.toLowerCase() ?? ""
  const sheet = character.spells.find(s => srdSlugify(s.name) === srdSlugify(spell.name))
  const ability = sheet?.ability ?? CASTING_ABILITY[className]
  if (!ability) {
    throw new Error(`${character.name} (${character.characterClass ?? "no class"}) has no Spellcasting feature to cast ${spell.name} with. If a species or feat grants it, add it with character_spell and its ability.`)
  }

  const level = spell.level
  const slot = level === 0 ? 0 : (slotLevel ?? level)
  if (level > 0 && (slot < level || slot > 9)) throw new Error(`${spell.name} is a level ${level} spell: cast it with a slot of level ${level} to 9, not ${slot}.`)

  // Scaled dice: a cantrip by character level ("player_level_5"), a leveled spell by slot ("slot_level_4").
  const scaled = spell.casting_options
    .map(o => ({ o, at: Number(/^(?:player|slot)_level_(\d+)$/.exec(o.type)?.[1]) }))
    .filter(({ o, at }) => o.damage_roll && (level === 0 ? o.type.startsWith("player") && at <= (character.level ?? 1) : o.type === `slot_level_${slot}`))
    .sort((a, b) => b.at - a.at)[0]?.o.damage_roll
  const fix = SPELL_DAMAGE_FIXES[spell.name] ?? {}
  const dice = (fix.dice ?? scaled ?? spell.damage_roll ?? "").replace(/\s+/g, "")

  const modifier = character.abilityModifier(ability)
  const attackBonus = character.proficiencyBonus + modifier
  const saveDC = 8 + character.proficiencyBonus + modifier
  // A spell offering a choice of types (Spirit Guardians' radiant or necrotic) needs the caster's pick.
  const types = (fix.types ?? spell.damage_types).map(t => t.toLowerCase())
  const picked = damageType?.trim().toLowerCase()
  if (picked && !types.includes(picked)) throw new Error(`${spell.name} deals ${types.join(" or ") || "no"} damage, not ${picked}.`)
  if (!picked && !fix.type && !fix.second && types.length > 1) throw new Error(`${spell.name} deals ${types.join(" or ")} damage: pass damageType with the one this casting uses.`)
  const mainType = fix.type ?? picked ?? types[0]
  // Agonizing Blast (an invocation kept as a trait) adds the casting modifier to each beam of Eldritch Blast, or of the cantrip its trait name names.
  const agonizing = level === 0 && modifier !== 0 && character.traits.some(t => /agonizing blast/i.test(t.name) && (spell.name === "Eldritch Blast" || t.name.toLowerCase().includes(spell.name.toLowerCase())))
  const firstDice = agonizing ? `${dice}${modifier > 0 ? "+" : ""}${modifier}` : dice
  const damage = dice && mainType ? [`${firstDice} ${mainType}`, ...(fix.second ? [fix.second(dice)] : [])] : []
  // Fixed healing (Regenerate's "4d8 + 15") already carries its bonus; the rest add the casting modifier.
  const healing = fix.heal?.(slot) ?? (!mainType && dice && /regains? .*hit points/i.test(spell.desc) ? (dice.includes("+") ? dice : `${dice}${modifier >= 0 ? "+" : ""}${modifier}`) : undefined)
  const saveAbility = spell.saving_throw_ability?.slice(0, 3).toLowerCase()
  const rawShape = (spell.shape_type ?? "").toLowerCase()
  const aoeShape: PreparedSpell["aoeShape"] =
    rawShape === "cone"
      ? "cone"
      : rawShape === "line"
        ? "line"
        : rawShape === "cube"
          ? "cube"
          : rawShape === "sphere" || rawShape === "cylinder" || rawShape === "emanation" || rawShape === "circle"
            ? "circle"
            : undefined
  const aoeSizeFt = typeof spell.shape_size === "number" && spell.shape_size > 0 ? spell.shape_size : undefined

  return {
    name: spell.name,
    level,
    slotLevel: slot,
    castingTime: spell.casting_time === "action" ? "action" : spell.casting_time === "bonus-action" ? "bonus" : spell.casting_time === "reaction" ? "reaction" : "long",
    concentration: spell.concentration,
    action: {
      name: spell.name,
      desc: spell.desc,
      // The cache marks a few buff spells (Bless) as attacks: only a damaging spell makes an attack roll.
      ...(spell.attack_roll && damage.length ? { toHit: attackBonus } : {}),
      damage,
      ...(saveAbility ? { dc: { ability: saveAbility, value: saveDC, onSave: /half as much damage/i.test(spell.desc) ? "half" : "none" } } : {}),
    },
    ...(healing ? { healing } : {}),
    attackBonus,
    saveDC,
    ...(typeof spell.range === "number" && spell.range > 0 ? { rangeFt: spell.range } : {}),
    ...(aoeShape ? { aoeShape } : {}),
    ...(aoeSizeFt ? { aoeSizeFt } : {}),
    offList: !sheet && !spell.classes.some(c => c.name.toLowerCase() === className),
    ...(sheet ? { sheet } : {}),
  }
}
