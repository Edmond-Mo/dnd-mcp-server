/**
 * Pure logic that turns SRD 2024 choices (species/class/background) plus caller-resolved
 * base ability scores into a ready-to-save CharacterOptions, and that resolves a level-up
 * against a character's stored SRD class/subclass. No MCP/transport imports.
 * See srd2024.ts for what's typed vs. text-shaped in the underlying data, and CLAUDE.md's
 * character.ts notes for why the derived fields here are descriptive, not mechanic-driving.
 */

import { pickDistinct, roll4d6DropLowest, uniformPick, type Rng } from "./dice.js"
import { syncSpellSlots } from "./spellcasting.js"
import { equipmentCostInGold, exactName } from "./srd.js"
import {
  abilityModifier,
  BONUS_FIELDS,
  type Ability,
  type AbilityScores,
  type Character,
  type CharacterOptions,
  type InventoryItem,
  type Resource,
  validateExpertise,
} from "./character.js"
import {
  ABILITY_KEYS,
  abilityKeyFromName,
  findArmor2024,
  itemMechanics,
  wornArmor,
  findBackground2024,
  findClass2024,
  findFeat2024,
  findSpecies2024,
  findSpeciesHPTrait,
  findSubclass2024,
  findWeapon2024,
  listArmorNames2024,
  listBackgrounds2024,
  listClasses2024,
  listEquipment2024,
  listResourceNames,
  listSpecies2024,
  listSubclasses2024,
  parseArmorClassDisplay,
  parseCoreTraitsTable,
  parseEquipmentChoice,
  parseFeatAbilityIncrease,
  parseHitDieSize,
  parseHPIncreaseTrait,
  parseSkillChoice,
  parseSpeedFeet,
  parseUnarmoredDefenseAbilities,
  splitEquipmentItems,
  repairSplitWords,
  weaponProfile,
} from "./srd2024.js"

export interface BuildCharacterOptions {
  name: string
  species: string
  class: string
  background: string
  /** Base ability scores, before the background's ability score increase is applied. */
  abilityScores: AbilityScores
  /**
   * The caller-resolved split of the background's ability score increase, e.g. { int: 2, wis: 1 }
   * or { int: 1, wis: 1, cha: 1 } -- 2024 rules give no fixed bonus, only a named set of
   * eligible abilities to choose from (validated against the background's own data below).
   */
  abilityScoreIncrease: Partial<Record<Ability, number>>
  /** SRD 2024 armor name, e.g. "Leather Armor". Omit to wear the class kit's armor (unarmored without one). */
  armor?: string
  /** Omit to carry the class kit's shield, if it has one. */
  shield?: boolean
  /** Skill names chosen from the class's eligible list -- must match its required count exactly. */
  skillProficiencies: string[]
  /** Tool proficiency picks -- informational only, not validated (no small closed set to check against). */
  toolProficiencies?: string[]
  /** The tool picked for a background that says "Choose one kind of ..." (e.g. "Dice Set" for a Gaming Set); required by such a background. */
  backgroundToolChoice?: string
  /** Skills with Expertise (proficiency bonus twice) -- each must be among the resulting skill proficiencies. */
  expertise?: string[]
  /** Letter (e.g. "A") chosen from the class's Starting Equipment options. */
  classEquipmentChoice: string
  /** Letter (e.g. "A") chosen from the background's Equipment options. */
  backgroundEquipmentChoice: string
}

interface Open5eFeature {
  name: string
  feature_type: string
  desc: string
  gained_at: Array<{ level: number }>
  /** Present on feature_type: "CLASS_TABLE_DATA" entries (e.g. Barbarian's "Rage Damage") -- a
   * level -> value table, separate from the (prose-only) main feature entry of the same concept. */
  data_for_class_table?: Array<{ level: number; column_value: string }>
}

interface Open5eClass {
  name: string
  hit_dice: string
  saving_throws: Array<{ name: string }>
  features: Open5eFeature[]
}

interface Open5eSubclass {
  name: string
  subclass_of: { name: string }
  features: Open5eFeature[]
}

interface Open5eSpecies {
  name: string
  traits: Array<{ name: string; desc: string }>
}

interface Open5eBackground {
  name: string
  benefits: Array<{ name: string; desc: string; type: string }>
}

interface Open5eArmor {
  name: string
  ac_display: string
}

interface Open5eFeat {
  name: string
  benefits: { desc: string }[]
}

/** Parses a background's "Ability Scores" benefit desc (e.g. "Intelligence, Wisdom, Charisma") into Ability keys. */
function eligibleAbilities(background: Open5eBackground): Set<Ability> {
  const benefit = background.benefits.find(b => b.type === "ability_score")
  if (!benefit) {
    throw new Error(
      `Background "${background.name}" has no ability score benefit`,
    )
  }
  return new Set(benefit.desc.split(",").map(name => abilityKeyFromName(name)))
}

/**
 * Validates the caller-resolved ability score increase against 2024 rules: every chosen
 * ability must be one the background allows, no single ability gets more than +2, and the
 * total is exactly +3 (the only two legal splits: one +2/one +1, or three +1s).
 */
function validateAbilityScoreIncrease(
  increase: Partial<Record<Ability, number>>,
  eligible: Set<Ability>,
): void {
  const entries = Object.entries(increase) as [Ability, number][]
  let total = 0
  for (const [ability, amount] of entries) {
    if (!eligible.has(ability)) {
      throw new Error(
        `"${ability}" is not an eligible ability for this background (eligible: ${[...eligible].join(", ")})`,
      )
    }
    if (!Number.isInteger(amount) || amount < 1 || amount > 2) {
      throw new Error(
        `Ability score increase for "${ability}" must be +1 or +2, got ${amount}`,
      )
    }
    total += amount
  }
  if (total !== 3) {
    throw new Error(
      `Ability score increases must total +3 (one +2/one +1, or three +1s), got +${total}`,
    )
  }
}

function applyAbilityScoreIncrease(
  base: AbilityScores,
  increase: Partial<Record<Ability, number>>,
): AbilityScores {
  const result = { ...base }
  for (const [ability, amount] of Object.entries(increase) as [
    Ability,
    number,
  ][]) {
    // 2024 rules: a background increase can't raise a score above 20
    if (result[ability] + amount > 20) {
      throw new Error(
        `"${ability}" would exceed 20 (currently ${result[ability]}, +${amount})`,
      )
    }
    result[ability] += amount
  }
  return result
}

/**
 * Resolves a background's granted feat (its "Feat" benefit, e.g. "Magic Initiate (Cleric)")
 * to a canonical SRD feat name by stripping a trailing parenthetical and looking it up.
 * Falls back to the raw benefit text if the lookup fails (e.g. a future background granting
 * a feat outside the cached 2024 feat list) or if the background grants no feat at all.
 */
function resolveBackgroundFeat(background: Open5eBackground): string | undefined {
  const benefit = background.benefits.find(b => b.type === "feat")
  if (!benefit) {
    return undefined
  }
  const candidateName = benefit.desc.replace(/\s*\(.*\)\s*$/, "").trim()
  try {
    // Exact only: a non-SRD feat from a homebrew background must stay itself, not become a similar SRD feat.
    return exactName(findFeat2024(candidateName) as Open5eFeat, candidateName, "Feat").name
  } catch {
    return benefit.desc
  }
}

/**
 * A class's Unarmored Defense abilities (e.g. Barbarian's [dex, con]), or undefined if it has none
 * or its text forbids the Shield being carried (Monk: "or wielding a Shield").
 */
function unarmoredDefenseAbilities(classData: Open5eClass, shield: boolean): Ability[] | undefined {
  const feature = classData.features.find(f => f.name === "Unarmored Defense")
  if (!feature || (shield && /wielding a Shield/i.test(feature.desc))) return undefined
  return parseUnarmoredDefenseAbilities(feature.desc)
}

function computeArmorClass(
  classData: Open5eClass,
  scores: AbilityScores,
  armor?: Open5eArmor,
  shield?: Open5eArmor,
): number {
  let ac: number
  if (armor) {
    const dexModifier = abilityModifier(scores.dex)
    const parsed = parseArmorClassDisplay(armor.ac_display)
    const appliedDex = parsed.dexBonus
      ? parsed.maxBonus !== undefined
        ? Math.min(dexModifier, parsed.maxBonus)
        : dexModifier
      : 0
    ac = parsed.base + appliedDex
  } else {
    const unarmoredAbilities = unarmoredDefenseAbilities(classData, !!shield)
    ac = unarmoredAbilities
      ? 10 +
        unarmoredAbilities.reduce((sum, a) => sum + abilityModifier(scores[a]), 0)
      : 10 + abilityModifier(scores.dex)
  }
  if (shield) {
    ac += parseArmorClassDisplay(shield.ac_display).base
  }
  return ac
}

/**
 * Expands paired starting melee/thrown weapon strings like "2 Daggers" or "2 Handaxes"
 * into individual weapon entries so each copy can be equipped, dual-wielded, or traded independently.
 * Leaves ammunition stacks ("20 Arrows", "10 Darts") untouched.
 */
function expandPairedStartingWeapon(name: string): InventoryItem[] | null {
  const m = /^([2-4])\s+(.+)$/.exec(name.trim())
  if (!m) return null
  const count = Number.parseInt(m[1], 10)
  const plural = m[2].trim()
  const singular = /s$/i.test(plural) && plural.length > 3 ? plural.slice(0, -1) : plural
  try {
    const profile = weaponProfile(singular)
    if (profile.ranged) return null
    return Array.from({ length: count }, () => ({ name: profile.name, equipped: false, slot: "weapon" as const }))
  } catch {
    return null
  }
}

/**
 * Starting gear as inventory: only the armor worn and shield carried start equipped (in their
 * capped slots), so unequipping them later recomputes AC (see refreshArmorClass).
 */
function startingInventory(items: string[], armorName: string | undefined, shield: boolean): InventoryItem[] {
  const inventory: InventoryItem[] = []
  for (const name of items) {
    const lower = name.toLowerCase()
    if (armorName && lower === armorName.toLowerCase()) {
      inventory.push({ name, equipped: true, slot: "armor" })
      continue
    }
    if (shield && lower === "shield") {
      inventory.push({ name, equipped: true, slot: "shield" })
      continue
    }
    const expanded = expandPairedStartingWeapon(name)
    if (expanded) {
      inventory.push(...expanded)
      continue
    }
    inventory.push({ name, equipped: false })
  }
  if (armorName && !inventory.some(i => i.slot === "armor")) inventory.push({ name: armorName, equipped: true, slot: "armor" })
  if (shield && !inventory.some(i => i.slot === "shield")) inventory.push({ name: "Shield", equipped: true, slot: "shield" })
  return inventory
}

/**
 * Recomputes base `ac` after `itemName` was equipped, unequipped, added or removed (or, with no
 * item, after an ability score changed) -- only when the item is armor wornArmor knows (`baseArmor`
 * is that copy's pick for an "any armor" item), the character has an SRD class, and every worn
 * armor/shield item resolves through wornArmor, since otherwise `ac` was set by hand and is left
 * alone. `ac` stays base AC: a magic +N is the item's acBonus, added on top like trait bonuses.
 */
export function refreshArmorClass(character: Character, itemName?: string, baseArmor?: string): void {
  const classKnown = listResourceNames("classes").some(n => n.toLowerCase() === character.characterClass?.toLowerCase())
  if ((itemName && !wornArmor(itemName, baseArmor)) || !classKnown) return
  // Accessories and weapons are never armor; skipping them saves a homebrew scan per item.
  const worn = character.inventory.filter(i => i.equipped && i.slot !== "accessory" && i.slot !== "weapon").map(i => ({ item: i, armor: wornArmor(i.name, i.baseArmor) }))
  if (worn.some(w => !w.armor && (w.item.slot === "armor" || w.item.slot === "shield"))) return
  const shield = worn.find(w => w.armor?.shield)?.armor
  const body = worn.find(w => w.armor && !w.armor.shield)?.armor
  character.ac = computeArmorClass(
    findClass2024(character.characterClass!) as Open5eClass,
    character.effectiveAbilityScores(),
    body as Open5eArmor | undefined, // computeArmorClass reads only ac_display
    shield as Open5eArmor | undefined,
  )
}

/**
 * Runs an inventory or trait change, then refreshArmorClass: for `itemName` as usual, or for the whole
 * sheet when the change moved an effective Dex, Con or Wis score (an Amulet of Health on a Barbarian),
 * since those feed armor and Unarmored Defense whatever the item is.
 */
export function withArmorRefresh<T>(character: Character, itemName: string, change: () => T): T {
  const baseArmor = () => character.inventory.find(i => i.name === itemName)?.baseArmor
  const armorSig = () =>
    character.inventory
      .filter(i => i.equipped && (i.slot === "armor" || i.slot === "shield"))
      .map(i => `${i.slot}:${i.name}:${i.baseArmor ?? ""}`)
      .sort()
      .join("|")
  const baseBefore = baseArmor() // read first: a removed copy's pick is gone afterwards
  const before = character.effectiveAbilityScores()
  const sigBefore = armorSig()
  const result = change()
  const after = character.effectiveAbilityScores()
  const moved = (["dex", "con", "wis"] as const).some(a => after[a] !== before[a])
  const armorEvictedOrChanged = armorSig() !== sigBefore
  refreshArmorClass(character, moved || armorEvictedOrChanged ? undefined : itemName, baseBefore ?? baseArmor())
  return result
}

const CATALOG_FIELDS = ["slot", "acBonus", "attackBonus", "damageBonus", "savingThrowBonus", "abilityCheckBonus", "abilityScores", "resistances"] as const

/**
 * Adds an item with the catalog's mechanics (itemMechanics, by exact name) filling every field the
 * caller left undefined, so a known magic item's bonuses never need typing by hand. A weapon-slot item
 * gets no attack/damage bonus copied: weaponAttack reads the catalog's +N at attack time, and a
 * copy's own value would read as a hand-set override. Charges
 * become a long-rest resource named after the item, unless one exists. Returns the fields taken from
 * the catalog ("charges" included when a resource was made).
 */
/** Bonuses typed by hand (not from the catalog) top out at a +3 item's, the SRD's largest flat item bonus. */
export const CUSTOM_ITEM_BONUS_LIMIT = 3

function assertCustomItemBonuses(item: Parameters<Character["addItem"]>[0]): void {
  for (const field of BONUS_FIELDS) {
    const value = item[field]
    const min = field === "acBonus" ? 0 : -CUSTOM_ITEM_BONUS_LIMIT
    if (value !== undefined && (!Number.isInteger(value) || value < min || value > CUSTOM_ITEM_BONUS_LIMIT)) {
      throw new Error(
        `"${item.name}": ${field} must be a whole number from ${min} to +${CUSTOM_ITEM_BONUS_LIMIT} (a +3 item is the SRD's largest), got ${value}. Catalog items bring their own bonuses -- omit it to use the catalog's.`,
      )
    }
  }
}

export function addItemFromCatalog(
  character: Character,
  item: Parameters<Character["addItem"]>[0],
): { unequipped: string[]; fromCatalog: string[] } {
  assertCustomItemBonuses(item)
  const mechanics = itemMechanics(item.name) ?? {}
  const filled: Record<string, unknown> = { ...item }
  const fromCatalog: string[] = []
  const isWeapon = (item.slot ?? mechanics.slot) === "weapon"
  for (const field of CATALOG_FIELDS) {
    if (filled[field] !== undefined || mechanics[field] === undefined) continue
    if (isWeapon && (field === "attackBonus" || field === "damageBonus")) continue
    filled[field] = structuredClone(mechanics[field])
    fromCatalog.push(field)
  }
  const result = character.addItem(filled as Parameters<Character["addItem"]>[0])
  if (mechanics.charges && !character.resources.some(r => r.name === item.name)) {
    character.addResource(item.name, mechanics.charges.max, "longRest")
    fromCatalog.push("charges")
  }
  return { ...result, fromCatalog }
}

function coreTraitsTable(classData: Open5eClass): Record<string, string> {
  const feature = classData.features.find(f => f.feature_type === "CORE_TRAITS_TABLE")
  if (!feature) {
    throw new Error(`Class "${classData.name}" has no Core Traits table`)
  }
  return parseCoreTraitsTable(feature.desc)
}

/** Matches caller input against a small set of valid options, case/whitespace-tolerant. */
function matchOption(input: string, options: string[]): string {
  const found = options.find(o => o.trim().toLowerCase() === input.trim().toLowerCase())
  if (!found) {
    throw new Error(`"${input}" is not one of the eligible options: ${options.join(", ")}`)
  }
  return found
}

function resolveSkillProficiencies(
  chosen: string[],
  choice: { count: number; options: string[] },
): string[] {
  if (chosen.length !== choice.count) {
    throw new Error(
      `Expected exactly ${choice.count} skill proficiencies, got ${chosen.length}`,
    )
  }
  const resolved = chosen.map(c => matchOption(c, choice.options))
  if (new Set(resolved).size !== resolved.length) {
    throw new Error(`Duplicate skill proficiency chosen: ${chosen.join(", ")}`)
  }
  return resolved
}

function resolveEquipmentChoice(letter: string, options: Record<string, string>): string {
  const key = letter.trim().toUpperCase()
  const text = options[key]
  if (!text) {
    throw new Error(
      `"${letter}" is not a valid equipment option (valid: ${Object.keys(options).join(", ")})`,
    )
  }
  return text
}

/** A background's fixed (non-choice) skill proficiencies, e.g. "Insight and Religion" -> ["Insight", "Religion"]. */
function backgroundFixedSkills(background: Open5eBackground): string[] {
  const benefit = background.benefits.find(b => b.type === "skill_proficiency")
  if (!benefit) {
    return []
  }
  return benefit.desc
    .split(/\s+and\s+/i)
    .map(s => s.trim())
    .filter(Boolean)
}

/** The tool kind a background has you choose from ("Gaming Set" for "Choose one kind of Gaming Set"), if any. */
function backgroundToolKind(background: Open5eBackground): string | undefined {
  const desc = background.benefits.find(b => b.type === "tool_proficiency")?.desc
  return /^Choose one kind of (.+)$/i.exec(desc ?? "")?.[1]
}

/** Six 4d6-drop-lowest scores, rerolled as a set until one is at least 15 and the modifiers total at least +1, so no companion is hopeless. */
export function rollAbilityArray(): number[] {
  for (;;) {
    const rolls = ABILITY_KEYS.map(() => roll4d6DropLowest().total)
    if (Math.max(...rolls) >= 15 && rolls.reduce((sum, r) => sum + abilityModifier(r), 0) >= 1) return rolls
  }
}

/** The abilities a class's "Primary Ability" text names: one at random for "Strength or Dexterity", both for "Dexterity and Wisdom". */
export function pickPrimaryAbilities(primaryAbility: string | undefined, rng: Rng = Math.random): Ability[] {
  const listed = (primaryAbility ?? "").split(/\s+(?:or|and)\s+|,\s*/i).filter(Boolean).map(abilityKeyFromName)
  return /\sor\s/i.test(primaryAbility ?? "") ? [uniformPick(listed, rng)] : pickDistinct(listed, listed.length, rng)
}

/**
 * Puts the highest rolls in the primary abilities; every other ability keeps the remaining rolls
 * in the order they came up, except that Con below 10 trades places with a random other score of
 * 10 or more, so a companion isn't dropped by one hit.
 */
export function arrangeForClass(rolls: number[], primaries: Ability[], rng: Rng = Math.random): AbilityScores {
  const remaining = [...rolls]
  const top = [...rolls].sort((a, b) => b - a).slice(0, primaries.length)
  for (const value of top) remaining.splice(remaining.indexOf(value), 1)
  const scores = {} as AbilityScores
  primaries.forEach((ability, i) => { scores[ability] = top[i] })
  const others = ABILITY_KEYS.filter(a => !primaries.includes(a))
  for (const ability of others) scores[ability] = remaining.shift()!
  const sturdier = others.filter(a => a !== "con" && scores[a] >= 10)
  if (others.includes("con") && scores.con < 10 && sturdier.length) {
    const swap = uniformPick(sturdier, rng)
    ;[scores.con, scores[swap]] = [scores[swap], scores.con]
  }
  return scores
}

/** The background's +3: +2 in a primary ability it allows (and +1 in another it allows); without one, either legal split at random. */
function rollAbilityIncrease(eligible: Ability[], primaries: Ability[], rng: Rng): Partial<Record<Ability, number>> {
  const favored = primaries.filter(a => eligible.includes(a))
  if (favored.length) {
    const plus2 = uniformPick(favored, rng)
    return { [plus2]: 2, [uniformPick(eligible.filter(a => a !== plus2), rng)]: 1 }
  }
  if (rng() < 0.5) return Object.fromEntries(eligible.map(a => [a, 1]))
  const [plus2, plus1] = pickDistinct(eligible, 2, rng)
  return { [plus2]: 2, [plus1]: 1 }
}

/** An equipment option letter, never one that is only coins ("155 GP") while a real kit is on offer. */
function rollEquipmentLetter(options: Record<string, string>, rng: Rng): string {
  const letters = Object.keys(options)
  const kits = letters.filter(l => !splitEquipmentItems(options[l]).every(i => /^\d+\s*(CP|SP|EP|GP|PP)$/i.test(i)))
  return uniformPick(kits.length ? kits : letters, rng)
}

/** Uniform from `entries`, skipping any in `avoid` (case-insensitive) unless that leaves none. */
function pickAvoiding(entries: string[], avoid: string[] = [], rng: Rng): string {
  const used = new Set(avoid.map(a => a.toLowerCase()))
  const fresh = entries.filter(e => !used.has(e.toLowerCase()))
  return uniformPick(fresh.length ? fresh : entries, rng)
}

/**
 * Every choice buildCharacterFromSRD needs, rolled, for a companion that's unusual but can hold
 * its own: species and class uniformly from the SRD (homebrew species included), avoiding any
 * already in `avoid` (the party) while others remain; any background; a rerolled-if-weak score set
 * with the best rolls in the class's primary ability (rollAbilityArray, arrangeForClass); the
 * background's +2 there when allowed; skills; a real gear kit, never the gold-only option; the
 * background's tool pick and a Rogue's Expertise. Exists so a companion isn't whatever the model
 * finds most typical.
 */
export function rollBuildOptions(
  name: string,
  avoid: { classes?: string[]; species?: string[] } = {},
  rng: Rng = Math.random,
): BuildCharacterOptions {
  const species = pickAvoiding(listSpecies2024(), avoid.species, rng)
  const classData = findClass2024(pickAvoiding(listClasses2024(), avoid.classes, rng)) as Open5eClass
  const background = findBackground2024(uniformPick(listBackgrounds2024(), rng)) as Open5eBackground

  const traits = coreTraitsTable(classData)
  const primaries = pickPrimaryAbilities(traits["Primary Ability"], rng)
  const abilityScores = arrangeForClass(rollAbilityArray(), primaries, rng)
  const abilityScoreIncrease = rollAbilityIncrease([...eligibleAbilities(background)], primaries, rng)

  const skillChoice = parseSkillChoice(traits["Skill Proficiencies"])
  const fixed = backgroundFixedSkills(background)
  const fresh = skillChoice.options.filter(s => !fixed.includes(s))
  const skillProficiencies = pickDistinct(fresh.length >= skillChoice.count ? fresh : skillChoice.options, skillChoice.count, rng)

  const classOptions = parseEquipmentChoice(traits["Starting Equipment"])
  const classEquipmentChoice = rollEquipmentLetter(classOptions, rng)
  const backgroundEquipment = background.benefits.find(b => b.type === "equipment")
  const backgroundEquipmentChoice = backgroundEquipment ? rollEquipmentLetter(parseEquipmentChoice(backgroundEquipment.desc), rng) : "A"

  const toolKind = backgroundToolKind(background)
  const toolOptions = toolKind ? listEquipment2024().map(e => e.name).filter(n => n.toLowerCase().startsWith(toolKind.toLowerCase() + ",")) : []
  const backgroundToolChoice = toolKind ? (toolOptions.length ? uniformPick(toolOptions, rng) : toolKind) : undefined

  // 2024 Rogue: Expertise in two of its skills at level 1.
  const expertiseAt1 = classData.features.some(f => f.name === "Expertise" && f.gained_at.some(g => g.level === 1))
  const expertise = expertiseAt1 ? pickDistinct([...skillProficiencies, ...fixed], 2, rng) : undefined

  return {
    name,
    species,
    class: classData.name,
    background: background.name,
    abilityScores,
    abilityScoreIncrease,
    skillProficiencies,
    backgroundToolChoice,
    expertise,
    classEquipmentChoice,
    backgroundEquipmentChoice,
  }
}

/** Builds a CharacterOptions from SRD 2024 species/class/background choices. Level 1 only. */
export function buildCharacterFromSRD(
  options: BuildCharacterOptions,
): CharacterOptions {
  const background = exactName(findBackground2024(options.background) as Open5eBackground, options.background, "Background")
  validateAbilityScoreIncrease(
    options.abilityScoreIncrease,
    eligibleAbilities(background),
  )
  const finalScores = applyAbilityScoreIncrease(
    options.abilityScores,
    options.abilityScoreIncrease,
  )

  const speciesData = exactName(findSpecies2024(options.species) as Open5eSpecies, options.species, "Species")
  const speedTrait = speciesData.traits.find(t => t.name === "Speed")
  if (!speedTrait) {
    throw new Error(`Species "${options.species}" has no Speed trait`)
  }
  const speed = parseSpeedFeet(speedTrait.desc)
  const hpTrait = findSpeciesHPTrait(speciesData.traits)
  const speciesHPBonus = hpTrait ? parseHPIncreaseTrait(hpTrait.desc).atCreation : 0

  const classData = findClass2024(options.class) as Open5eClass
  const hitDie = parseHitDieSize(classData.hit_dice)
  const backgroundFeat = resolveBackgroundFeat(background)
  // Tough (not in the SRD; a homebrew background can grant it): +2 HP per level, so +2 at level 1.
  const maxHP = hitDie + abilityModifier(finalScores.con) + speciesHPBonus + (backgroundFeat === "Tough" ? 2 : 0)
  const savingThrowProficiencies = classData.saving_throws.map(s =>
    abilityKeyFromName(s.name),
  )

  const traits = coreTraitsTable(classData)
  const skillChoice = parseSkillChoice(traits["Skill Proficiencies"])
  const chosenSkills = resolveSkillProficiencies(options.skillProficiencies, skillChoice)
  const fixedSkills = backgroundFixedSkills(background).filter(
    s => !chosenSkills.includes(s),
  )
  const fixedProficiencyRows = ["Weapon Proficiencies", "Armor Training", "Tool Proficiencies"]
    .filter(label => traits[label])
    .map(label => `${label}: ${traits[label]}`)
  const backgroundToolDesc = background.benefits.find(b => b.type === "tool_proficiency")?.desc
  const toolKind = backgroundToolKind(background)
  if (toolKind && !options.backgroundToolChoice?.trim()) {
    throw new Error(`"${background.name}" has you choose one kind of ${toolKind}: pass backgroundToolChoice (e.g. the exact tool name).`)
  }
  if (!toolKind && options.backgroundToolChoice) {
    throw new Error(`"${background.name}" gives ${backgroundToolDesc ?? "no tool"}, not a choice: leave out backgroundToolChoice.`)
  }
  const backgroundTool = toolKind ? options.backgroundToolChoice!.trim() : backgroundToolDesc
  // A tool can come from both class and background (a Criminal Rogue's Thieves' Tools): list it once.
  const classTools = (traits["Tool Proficiencies"] ?? "").toLowerCase()
  const proficiencies = [...new Set([
    ...chosenSkills,
    ...fixedSkills,
    ...fixedProficiencyRows,
    ...(backgroundTool && !classTools.includes(backgroundTool.toLowerCase()) ? [backgroundTool] : []),
    ...(options.toolProficiencies ?? []),
  ])]
  if (options.expertise?.length) validateExpertise(proficiencies, options.expertise)

  const classEquipment = resolveEquipmentChoice(
    options.classEquipmentChoice,
    parseEquipmentChoice(traits["Starting Equipment"]),
  )
  // Unless told otherwise, wear the armor and shield the class kit comes with.
  const gear = splitEquipmentItems(classEquipment).map(repairSplitWords).map(i => i.toLowerCase())
  const armorName = options.armor ?? listArmorNames2024().find(a => a !== "Shield" && gear.includes(a.toLowerCase()))
  const armorData = armorName ? (findArmor2024(armorName) as Open5eArmor) : undefined
  const shieldData = (options.shield ?? gear.includes("shield")) ? (findArmor2024("Shield") as Open5eArmor) : undefined
  const ac = computeArmorClass(classData, finalScores, armorData, shieldData)
  const backgroundEquipmentBenefit = background.benefits.find(b => b.type === "equipment")
  if (!backgroundEquipmentBenefit) {
    throw new Error(`Background "${background.name}" has no equipment benefit`)
  }
  // "Gaming Set (same as above)" in the gear is the tool chosen above.
  const backgroundEquipment = resolveEquipmentChoice(
    options.backgroundEquipmentChoice,
    parseEquipmentChoice(backgroundEquipmentBenefit.desc),
  ).replaceAll(`${toolKind} (same as above)`, backgroundTool ?? "")

  const seededResource = seedClassResource(classData.name, 1)

  // Coin entries in the equipment text ("4 GP") are starting gold, not items.
  const startingItems: string[] = []
  let gold = 0
  for (const item of [...splitEquipmentItems(classEquipment), ...splitEquipmentItems(backgroundEquipment)].map(repairSplitWords)) {
    const coins = /^(\d+)\s*(CP|SP|EP|GP|PP)$/i.exec(item)
    if (coins) {
      gold += equipmentCostInGold({ cost: { quantity: parseInt(coins[1], 10), unit: coins[2].toLowerCase() } })
    } else {
      startingItems.push(item)
    }
  }

  return {
    name: options.name,
    abilityScores: finalScores,
    maxHP,
    ac,
    race: speciesData.name,
    characterClass: classData.name,
    background: background.name,
    backgroundFeat,
    level: 1,
    speed,
    proficiencies,
    ...(options.expertise?.length ? { expertise: options.expertise } : {}),
    savingThrowProficiencies,
    // Descriptive notes (Luck, Darkvision, ...) so the sheet shows them; Speed is stored as `speed`.
    traits: speciesData.traits.filter(t => t.name !== "Speed").map(t => ({ name: t.name, source: "species" as const })),
    inventory: startingInventory(startingItems, armorData?.name, Boolean(shieldData)),
    gold,
    resources: seededResource ? [{ ...seededResource, current: seededResource.max }] : [],
  }
}

/** A sheet's race as SRD or homebrew species data, or undefined for a freeform race (create_character takes any text) that no species file describes. */
function knownSpecies(race: string): Open5eSpecies | undefined {
  try {
    return exactName(findSpecies2024(race) as Open5eSpecies, race, "Species")
  } catch {
    return undefined
  }
}

/** The level a class grants its subclass choice at. Falls back to 3 (2024 rules' near-universal
 * value, and every cached class that has this data at all uses it) when the source data's
 * `gained_at` is empty -- a known Open5e gap for Bard specifically. */
function subclassGrantLevel(classData: Open5eClass): number {
  const feature = classData.features.find(f => /subclass/i.test(f.name))
  return feature?.gained_at[0]?.level ?? 3
}

function featuresAtLevel(features: Open5eFeature[], level: number): string[] {
  return features.filter(f => f.gained_at.some(g => g.level === level)).map(f => f.name)
}

/**
 * Resolves every CLASS_TABLE_DATA feature (e.g. Barbarian's "Rage Damage": +2/+3/+4 by level) to
 * its value at `level`: the highest-level row at or below `level`. Rows in the cached data are
 * NOT level-sorted (e.g. one class's rows run 1, 10, 11, 2, ...), so this picks the max
 * qualifying row rather than assuming order. Omits a feature entirely if no row qualifies yet.
 */
function classTableValuesAtLevel(features: Open5eFeature[], level: number): Record<string, string> {
  const result: Record<string, string> = {}
  for (const f of features) {
    if (f.feature_type !== "CLASS_TABLE_DATA" || !f.data_for_class_table) continue
    const applicable = f.data_for_class_table.filter(row => row.level <= level)
    if (applicable.length === 0) continue
    result[f.name] = applicable.reduce((a, b) => (b.level > a.level ? b : a)).column_value
  }
  return result
}

/**
 * Auto-derived numeric class-feature progressions at a given level (e.g. { "Rage Damage": "+2" })
 * -- informational only, not persisted on Character and not auto-applied to any roll. Most of
 * these (Rage, Sneak Attack, ...) are conditional or resource-gated rather than a flat always-on
 * bonus; the caller decides how (or whether) to act on the number, e.g. applying it ad-hoc to a
 * specific attack call, or recording it as a Character.traits entry if it's genuinely unconditional.
 */
export function classFeatureProgressionsAtLevel(
  className: string,
  level: number,
  subclassName?: string,
): Record<string, string> {
  const classData = findClass2024(className) as Open5eClass
  const progressions = classTableValuesAtLevel(classData.features, level)
  if (subclassName) {
    Object.assign(
      progressions,
      classTableValuesAtLevel((findSubclass2024(subclassName) as Open5eSubclass).features, level),
    )
  }
  return progressions
}

/**
 * The handful of 2024 SRD classes with a genuine spendable resource pool, keyed by class name.
 * `tableColumn` names the CLASS_TABLE_DATA feature holding the per-level max (verified directly
 * against `srd2024/classes/*.json` this session -- other numeric columns like Bardic Die, Martial
 * Arts, Weapon Mastery, Favored Enemy, and Sneak Attack are die sizes or unrelated counts, not
 * spendable pools, and there's no structural signal in the cached data to tell them apart, so this
 * mapping is a hardcoded, editorially-verified table, matching CONDITION_EFFECTS's precedent in
 * character.ts). `recharge` simplifies each resource's real short-rest text to Resource's
 * all-or-nothing model, more generous than the real rule for Rage/Second Wind/Channel Divinity
 * (which actually only regain one use on a Short Rest) and less generous for Sorcery Points from
 * level 5 on (not modeling the Sorcerous Restoration feature's partial Short Rest recovery) --
 * see ROADMAP.md's Character section for both gaps.
 */
const CLASS_RESOURCES: Record<
  string,
  { resourceName: string; tableColumn: string; recharge: Resource["recharge"] }
> = {
  Barbarian: { resourceName: "Rage", tableColumn: "Rages", recharge: "both" },
  Cleric: { resourceName: "Channel Divinity", tableColumn: "Channel Divinity", recharge: "both" },
  Fighter: { resourceName: "Second Wind", tableColumn: "Second Wind", recharge: "both" },
  Monk: { resourceName: "Focus Points", tableColumn: "Focus Points", recharge: "both" },
  Paladin: { resourceName: "Channel Divinity", tableColumn: "Channel Divinity", recharge: "both" },
  Sorcerer: { resourceName: "Sorcery Points", tableColumn: "Sorcery Points", recharge: "longRest" },
}

/**
 * Resolves a class's spendable resource pool (name, max, recharge) at a given level, or
 * `undefined` when the class has no recognized resource at all, or its resource simply isn't
 * granted yet at this level (e.g. a level-1 Cleric -- Channel Divinity doesn't appear until level
 * 2). Both cases resolve the same way: `classTableValuesAtLevel` (via
 * `classFeatureProgressionsAtLevel`) already omits a feature entirely when no row qualifies at or
 * below `level`, so there is no separate "not yet granted" error path to build -- only a
 * `CLASS_RESOURCES` entry whose `tableColumn` doesn't match any feature in the class's cached data
 * at all would be a real authoring mistake, and that fails this function's own tests against live
 * cached JSON rather than needing a runtime guard here.
 */
export function seedClassResource(
  className: string,
  level: number,
  subclassName?: string,
): { name: string; max: number; recharge: Resource["recharge"] } | undefined {
  const entry = CLASS_RESOURCES[className]
  if (!entry) return undefined
  const progressions = classFeatureProgressionsAtLevel(className, level, subclassName)
  const value = progressions[entry.tableColumn]
  if (value === undefined) return undefined
  return { name: entry.resourceName, max: parseInt(value, 10), recharge: entry.recharge }
}

/**
 * Whether a class grants a feat choice at this level -- every cached class has a feature named
 * "Ability Score Improvement" (levels 4/8/12/16, plus 6/14 for Fighter) and "Epic Boon" (level
 * 19); both represent "pick a feat," just from different pools (the general feat list vs. the
 * Boon-of-* feats specifically -- not enforced here, same light-touch trust as everywhere else
 * in this builder).
 */
function featGrantedAtLevel(classData: Open5eClass, level: number): boolean {
  return classData.features.some(
    f => /ability score improvement|epic boon/i.test(f.name) && f.gained_at.some(g => g.level === level),
  )
}

/**
 * Validates an ability score increase against the "Ability Score Improvement" feat's own rule
 * (distinct from a background's +3-total rule): exactly one ability +2, or exactly two abilities
 * +1 each, and no resulting score may exceed 20.
 */
function validateFeatAbilityScoreIncrease(
  character: Character,
  increase: Partial<Record<Ability, number>>,
): void {
  const entries = Object.entries(increase) as [Ability, number][]
  if (entries.length === 1) {
    if (entries[0][1] !== 2) {
      throw new Error(
        `A single ability score increase from this feat must be exactly +2, got +${entries[0][1]}`,
      )
    }
  } else if (entries.length === 2) {
    const bad = entries.find(([, amount]) => amount !== 1)
    if (bad) {
      throw new Error(
        `A two-ability split from this feat must be +1 each, got "${bad[0]}": +${bad[1]}`,
      )
    }
  } else {
    throw new Error(
      `This feat's ability score increase must be one ability +2, or two abilities +1 each -- got ${entries.length} entries`,
    )
  }
  for (const [ability, amount] of entries) {
    const resulting = character.abilityScores[ability] + amount
    if (resulting > 20) {
      throw new Error(
        `"${ability}" would exceed 20 (currently ${character.abilityScores[ability]}, +${amount})`,
      )
    }
  }
}

/**
 * Applies a non-ASI feat's built-in "half-feat" ability score increase, if it has one (see
 * parseFeatAbilityIncrease). Unlike validateFeatAbilityScoreIncrease's ASI rule -- which throws
 * if a choice would exceed 20, since the caller must pick a *different* valid split -- a half-feat
 * can still be taken past that cap: the SRD's own "to a maximum of 20" phrasing means the
 * increase itself is silently skipped (the feat's other benefits still apply), not that the feat
 * becomes unselectable.
 */
function applyHalfFeatIncrease(
  character: Character,
  featData: Open5eFeat,
  featAbilityChoice: Ability | undefined,
): void {
  const increase = parseFeatAbilityIncrease(featData.benefits)
  if (!increase) {
    if (featAbilityChoice) {
      throw new Error(
        `"${featData.name}" has no built-in ability score increase -- featAbilityChoice doesn't apply`,
      )
    }
    return
  }

  if (increase.requiresSavingThrowGap) {
    const eligible = ABILITY_KEYS.filter(
      a => !(character.savingThrowProficiencies ?? []).includes(a),
    )
    if (eligible.length === 0) {
      throw new Error(
        `"${featData.name}" requires an ability "${character.name}" lacks saving throw proficiency in, but they're proficient in all six.`,
      )
    }
    if (!featAbilityChoice) {
      throw new Error(
        `"${featData.name}" requires featAbilityChoice -- one of: ${eligible.join(", ")}`,
      )
    }
    if (!eligible.includes(featAbilityChoice)) {
      throw new Error(
        `"${featAbilityChoice}" isn't eligible for "${featData.name}" -- choose one of: ${eligible.join(", ")} (abilities "${character.name}" already has saving throw proficiency in are excluded)`,
      )
    }
    if (character.abilityScores[featAbilityChoice] < (increase.max ?? 20)) {
      character.abilityScores[featAbilityChoice] += 1
    }
    character.savingThrowProficiencies = [
      ...(character.savingThrowProficiencies ?? []),
      featAbilityChoice,
    ]
    return
  }

  if (increase.abilities.length === 1) {
    const [ability] = increase.abilities
    if (featAbilityChoice && featAbilityChoice !== ability) {
      throw new Error(
        `"${featData.name}" only grants +1 to "${ability}" -- featAbilityChoice "${featAbilityChoice}" doesn't apply`,
      )
    }
    if (character.abilityScores[ability] < (increase.max ?? 20)) {
      character.abilityScores[ability] += 1
    }
    return
  }

  if (!featAbilityChoice) {
    throw new Error(
      `"${featData.name}" grants +1 to one of: ${increase.abilities.join(", ")} -- pass featAbilityChoice`,
    )
  }
  if (!increase.abilities.includes(featAbilityChoice)) {
    throw new Error(
      `"${featAbilityChoice}" isn't one of "${featData.name}"'s eligible abilities: ${increase.abilities.join(", ")}`,
    )
  }
  if (character.abilityScores[featAbilityChoice] < (increase.max ?? 20)) {
    character.abilityScores[featAbilityChoice] += 1
  }
}

export interface LevelUpResult {
  newLevel: number
  hpGained: number
  newProficiencyBonus: number
  xpForNextLevel: number | null
  newLevelFeatures: string[]
  /** See classFeatureProgressionsAtLevel's comment -- informational, not auto-applied. */
  classFeatureProgressions: Record<string, string>
}

/**
 * The character's hit die size: from their SRD 2024 class when set (any `hitDieSize` is
 * ignored), otherwise the caller's `hitDieSize`, which must be a real class hit die.
 */
export function resolveHitDieSize(character: Character, hitDieSize?: number): number {
  if (character.characterClass) {
    return parseHitDieSize((findClass2024(character.characterClass) as Open5eClass).hit_dice)
  }
  if (hitDieSize === undefined) {
    throw new Error(`"${character.name}" has no characterClass set -- pass hitDieSize explicitly.`)
  }
  if (![6, 8, 10, 12].includes(hitDieSize)) {
    throw new Error(`hitDieSize must be 6, 8, 10 or 12, got ${hitDieSize}.`)
  }
  return hitDieSize
}

/**
 * Resolves a level-up against a character's stored SRD class (and, once chosen, subclass).
 * `hitDieSize` is only needed as a fallback when the character has no `characterClass` set
 * (e.g. a freeform-created character); when it does, the hit die is resolved from SRD data
 * and any caller-supplied `hitDieSize` is ignored.
 */
// Mutates `character` before validating the subclass/feat/score options: a caller that catches a throw must discard the character, not save it.
export function resolveLevelUp(
  character: Character,
  options: {
    hitDieSize?: number
    roll?: boolean
    subclass?: string
    featChoice?: string
    abilityScoreIncrease?: Partial<Record<Ability, number>>
    featAbilityChoice?: Ability
  },
): LevelUpResult {
  const hitDie = resolveHitDieSize(character, options.hitDieSize)
  if (!character.characterClass) {
    const unusable = (["subclass", "featChoice", "abilityScoreIncrease", "featAbilityChoice"] as const).filter((k) => options[k] !== undefined)
    if (unusable.length) {
      throw new Error(`"${character.name}" has no characterClass set, so ${unusable.join(", ")} can't be applied -- level up without them.`)
    }
    const summary = character.levelUp(hitDie, { roll: options.roll })
    return { ...summary, newLevelFeatures: [], classFeatureProgressions: {} }
  }

  const classData = findClass2024(character.characterClass) as Open5eClass
  const summary = character.levelUp(hitDie, {
    roll: options.roll,
  })
  const conModBefore = character.abilityModifier("con")
  const scoresBefore = character.effectiveAbilityScores()
  /** Raises max HP (and current HP, unless downed) as part of this level's gain. */
  const gainMaxHP = (amount: number) => {
    if (amount <= 0) return
    character.maxHP += amount
    if (character.hp > 0) character.hp += amount
    summary.hpGained += amount
  }
  // Tough: +2 HP at every level after the one it was taken at.
  if (character.feats.includes("Tough") || character.backgroundFeat === "Tough") gainMaxHP(2)

  if (character.race) {
    const speciesData = knownSpecies(character.race)
    const hpTrait = speciesData && findSpeciesHPTrait(speciesData.traits)
    const perLevel = hpTrait ? parseHPIncreaseTrait(hpTrait.desc).perLevel : 0
    gainMaxHP(perLevel)
  }

  if (options.subclass) {
    const subclassData = exactName(findSubclass2024(options.subclass) as Open5eSubclass, options.subclass, "Subclass")
    if (subclassData.subclass_of.name !== character.characterClass) {
      throw new Error(
        `"${options.subclass}" is a subclass of "${subclassData.subclass_of.name}", not "${character.characterClass}"`,
      )
    }
    const grantLevel = subclassGrantLevel(classData)
    if (summary.newLevel < grantLevel) {
      throw new Error(
        `"${character.characterClass}" grants its subclass at level ${grantLevel}, not ${summary.newLevel}`,
      )
    }
    // Past the grant level only a sheet with no subclass yet may take one (a character who never recorded theirs).
    if (character.subclass) {
      throw new Error(`"${character.name}" already has the subclass "${character.subclass}"`)
    }
    character.subclass = subclassData.name
  }

  if (options.featChoice) {
    if (!featGrantedAtLevel(classData, summary.newLevel)) {
      throw new Error(
        `"${character.characterClass}" doesn't grant a feat choice at level ${summary.newLevel}`,
      )
    }
    const featData = exactName(findFeat2024(options.featChoice) as Open5eFeat, options.featChoice, "Feat")
    const resolvedFeatName = featData.name
    if (resolvedFeatName === "Ability Score Improvement") {
      if (!options.abilityScoreIncrease) {
        throw new Error(
          `"Ability Score Improvement" requires an abilityScoreIncrease`,
        )
      }
      validateFeatAbilityScoreIncrease(character, options.abilityScoreIncrease)
      for (const [ability, amount] of Object.entries(options.abilityScoreIncrease) as [
        Ability,
        number,
      ][]) {
        character.abilityScores[ability] += amount
      }
    } else if (options.abilityScoreIncrease) {
      throw new Error(
        `abilityScoreIncrease only applies to the "Ability Score Improvement" feat, not "${resolvedFeatName}"`,
      )
    } else {
      applyHalfFeatIncrease(character, featData, options.featAbilityChoice)
    }
    character.addFeat(resolvedFeatName)
    if (resolvedFeatName === "Tough") gainMaxHP(2 * summary.newLevel)
    if (resolvedFeatName.toLowerCase() === "boon of fortitude") gainMaxHP(40)
  }
  // A higher Constitution modifier raises max HP for every level, past ones included.
  gainMaxHP((character.abilityModifier("con") - conModBefore) * summary.newLevel)

  const newLevelFeatures = [
    ...featuresAtLevel(classData.features, summary.newLevel),
    ...(character.subclass
      ? (findSubclass2024(character.subclass) as Open5eSubclass).features
          // A subclass taken late brings every feature up to this level, not only this level's.
          .filter(f => f.gained_at.some(g => (options.subclass ? g.level <= summary.newLevel : g.level === summary.newLevel)))
          .map(f => f.name)
      : []),
  ]
  const classFeatureProgressions = classFeatureProgressionsAtLevel(
    character.characterClass,
    summary.newLevel,
    character.subclass,
  )

  const seededResource = seedClassResource(character.characterClass, summary.newLevel, character.subclass)
  if (seededResource) {
    character.addResource(seededResource.name, seededResource.max, seededResource.recharge)
  }
  syncSpellSlots(character)

  // Dex feeds armor and Unarmored Defense; Con and Wis feed Unarmored Defense too.
  const scoresAfter = character.effectiveAbilityScores()
  if ((["dex", "con", "wis"] as const).some(a => scoresAfter[a] !== scoresBefore[a])) refreshArmorClass(character)

  return { ...summary, newLevelFeatures, classFeatureProgressions }
}

/** One feat level's choice for levelUpTo, as level_up_character takes it. */
export interface FeatLevelChoice {
  level: number
  featChoice: string
  abilityScoreIncrease?: Partial<Record<Ability, number>>
  featAbilityChoice?: Ability
}

/**
 * create_character_from_srd's `level`: levels a fresh sheet up to `targetLevel` through resolveLevelUp, as level_up_character
 * would (average hit points), with the subclass and each feat level's choice taken from the caller. Never guesses a choice:
 * before changing anything it throws, listing every choice the levels need and weren't given (and any given that no level takes).
 */
export function levelUpTo(
  character: Character,
  targetLevel: number,
  choices: { subclass?: string; feats?: FeatLevelChoice[] } = {},
): LevelUpResult[] {
  if (!character.characterClass) throw new Error(`"${character.name}" has no class to level in.`)
  if (!Number.isInteger(targetLevel) || targetLevel < 1 || targetLevel > 20) throw new Error(`level must be a whole number from 1 to 20, got ${targetLevel}.`)
  const classData = findClass2024(character.characterClass) as Open5eClass
  const from = (character.level ?? 1) + 1
  const grant = subclassGrantLevel(classData)
  const feats = choices.feats ?? []
  const featLevels = Array.from({ length: Math.max(0, targetLevel - from + 1) }, (_, i) => from + i).filter(l => featGrantedAtLevel(classData, l))
  const problems: string[] = []
  if (choices.subclass && targetLevel < grant) problems.push(`subclass: ${classData.name} takes one at level ${grant}, above level ${targetLevel}`)
  if (!choices.subclass && !character.subclass && targetLevel >= grant && grant >= from) {
    const options = listSubclasses2024().filter(name => (findSubclass2024(name) as Open5eSubclass).subclass_of.name === classData.name)
    problems.push(`subclass (level ${grant}): one of ${options.join(", ")}`)
  }
  for (const level of featLevels) {
    if (!feats.some(f => f.level === level)) problems.push(`feats: a featChoice for level ${level} (e.g. "Ability Score Improvement" with abilityScoreIncrease)`)
  }
  for (const f of feats) {
    if (!featLevels.includes(f.level)) problems.push(`feats: level ${f.level} grants no feat choice between levels ${from} and ${targetLevel} (feat levels: ${featLevels.join(", ") || "none"})`)
    else if (feats.filter(o => o.level === f.level).length > 1) problems.push(`feats: level ${f.level} is listed more than once`)
  }
  if (problems.length > 0) throw new Error(`Leveling to ${targetLevel} needs these choices settled: ${[...new Set(problems)].join("; ")}.`)

  const results: LevelUpResult[] = []
  for (let level = from; level <= targetLevel; level++) {
    const { level: _level, ...feat } = feats.find(f => f.level === level) ?? { level }
    results.push(resolveLevelUp(character, { roll: false, ...(level === grant ? { subclass: choices.subclass } : {}), ...feat }))
  }
  return results
}

/**
 * Levels a freshly built companion up to `targetLevel` the way a player might: hit points rolled,
 * a random subclass of its class at the grant level, and an Ability Score Improvement at each feat
 * level (+2 to the class's best primary ability with room, else +1 to two abilities, preferring
 * primaries, then Con). Returns each level's result.
 */
export function rollLevelUps(character: Character, targetLevel: number, rng: Rng = Math.random): LevelUpResult[] {
  if (!character.characterClass) throw new Error(`"${character.name}" has no class to level in.`)
  const classData = findClass2024(character.characterClass) as Open5eClass
  const primaries = (coreTraitsTable(classData)["Primary Ability"] ?? "")
    .split(/\s+(?:or|and)\s+|,\s*/i).filter(Boolean).map(abilityKeyFromName)
  const subclasses = listSubclasses2024().filter(name =>
    (findSubclass2024(name) as Open5eSubclass).subclass_of.name === classData.name)
  const results: LevelUpResult[] = []
  while ((character.level ?? 1) < targetLevel) {
    const next = (character.level ?? 1) + 1
    const scores = character.abilityScores
    const byScore = (list: Ability[]) => [...list].sort((a, b) => scores[b] - scores[a])
    const order = [...new Set([...byScore(primaries), "con" as Ability, ...byScore(ABILITY_KEYS)])]
    let abilityScoreIncrease: Partial<Record<Ability, number>> | undefined
    if (featGrantedAtLevel(classData, next)) {
      const plus2 = order.find(a => scores[a] <= 18)
      const plus1s = order.filter(a => scores[a] <= 19).slice(0, 2)
      abilityScoreIncrease = plus2 ? { [plus2]: 2 } : plus1s.length === 2 ? Object.fromEntries(plus1s.map(a => [a, 1])) : undefined
    }
    results.push(resolveLevelUp(character, {
      roll: true,
      subclass: next === subclassGrantLevel(classData) && !character.subclass && subclasses.length ? uniformPick(subclasses, rng) : undefined,
      ...(abilityScoreIncrease ? { featChoice: "Ability Score Improvement", abilityScoreIncrease } : {}),
    }))
  }
  return results
}

/**
 * Weapon Mastery picks for a class that has the feature: as many as its table allows at its level
 * (2 where the table has no column), the weapons it carries first, then random weapons it is
 * proficient with ("Finesse or Light" martial weapons only, for a Rogue).
 */
export function rollWeaponMasteries(character: Character, rng: Rng = Math.random): string[] {
  if (!character.characterClass) return []
  const classData = findClass2024(character.characterClass) as Open5eClass
  if (!classData.features.some(f => f.name === "Weapon Mastery" && f.feature_type !== "CLASS_TABLE_DATA")) return []
  const count = Number(classTableValuesAtLevel(classData.features, character.level ?? 1)["Weapon Mastery"] ?? 2)
  const masteryOf = (name: string) => { try { return weaponProfile(name).mastery?.weapon } catch { return undefined } }
  const carried = [...new Set(character.inventory.map(i => masteryOf(i.name)).filter((w): w is string => Boolean(w)))]
  const limited = /finesse or light/i.test(coreTraitsTable(classData)["Weapon Proficiencies"] ?? "")
  const usable = listResourceNames("weapons").filter(name => {
    if (carried.includes(name) || !masteryOf(name)) return false
    if (!limited) return true
    const data = findWeapon2024(name) as { is_simple: boolean; properties: { property: { name: string } }[] }
    return data.is_simple || data.properties.some(p => ["Finesse", "Light"].includes(p.property.name))
  })
  return [...pickDistinct(carried, count, rng), ...pickDistinct(usable, Math.max(0, count - carried.length), rng)]
}

/** character_set_weapon_masteries: replaces the sheet's mastered weapons, each an exact weapon with a 2024 mastery, stored by base weapon name. */
export function setWeaponMasteries(character: Character, weapons: string[]): Array<{ weapon: string; mastery: string }> {
  const picks = weapons.map(name => {
    const { mastery } = weaponProfile(name)
    if (!mastery) throw new Error(`${name} has no Weapon Mastery property.`)
    return { weapon: mastery.weapon, mastery: mastery.name }
  })
  character.weaponMasteries = [...new Set(picks.map(p => p.weapon))]
  return picks
}
