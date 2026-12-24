/**
 * Party Inventory, Side-by-Side Gear Comparison & 5e Best-Fit Suitability Engine.
 *
 * Pure, deterministic evaluation over live Character sheets + 2024 SRD armor/weapon data.
 * No MCP/transport imports so it can be unit-tested cleanly and called by both `partySheet.ts`
 * and app-only MCP handlers in `index.ts`.
 */

import {
  Character,
  abilityModifier,
  type Ability,
  type AbilityScores,
  type InventoryItem,
} from "./character.js"
import { withArmorRefresh } from "./characterBuilder.js"
import { loadOrThrow, save } from "./characterStore.js"
import { parseDamageNotation } from "./dice.js"
import type { Encounter } from "./encounter.js"
import { syncEncounterCombatant } from "./encounterService.js"
import { findArmor2024, findWeapon2024, weaponProfile, type WeaponProfile } from "./srd2024.js"

export type EquipSlot = "armor" | "shield" | "weapon" | "accessory"
export type ItemCategory = "armor" | "shield" | "weapon" | "accessory" | "consumable" | "quest" | "gear"

export interface ItemSpec {
  name: string
  quantity: number
  equipped: boolean
  slot: EquipSlot | null
  category: ItemCategory
  /** For weapons: distinguishes 1-handed melee (can equip Main Hand or Off-Hand), 2-handed melee, and ranged weapons. */
  weaponKind?: "melee-1h" | "melee-2h" | "ranged"
  /** True for Light melee weapons eligible for Two-Weapon Fighting off-hand attacks. */
  isLight?: boolean
  subtitle: string
  stats: string[]
  notes?: string
}

export interface ComparisonDelta {
  label: string
  before: string
  after: string
  diff: string
  tone: "up" | "down" | "neutral" | "warn"
}

export interface ItemComparison {
  characterName: string
  slot: EquipSlot
  proficient: boolean
  warnings: string[]
  replaces: ItemSpec | null
  deltas: ComparisonDelta[]
  scoreDelta: number
  verdict: "upgrade" | "sidegrade" | "downgrade" | "unusable"
  shortBadge?: string
}

export interface PartyArmoryItem {
  id: string
  /** Zero-based index inside owner's inventory (disambiguates duplicate item names like two separate Daggers). */
  itemIndex: number
  owner: string
  item: InventoryItem
  spec: ItemSpec
  comparisons: Record<string, ItemComparison>
  bestFor: {
    characterName: string
    shortBadge: string
    scoreDelta: number
    isOwner: boolean
  } | null
}

export interface LoadoutProposal {
  id: string
  /** Exact PartyArmoryItem.id (`owner::index::name`) of the source inventory item. */
  itemId: string
  itemName: string
  fromCharacter: string
  toCharacter: string
  slot: EquipSlot
  replacesName: string | null
  reason: string
  shortBadge: string
  warnings: string[]
  scoreDelta: number
}

export interface PartyArmoryPayload {
  items: PartyArmoryItem[]
  proposals: LoadoutProposal[]
  inCombat: boolean
}

const CONSUMABLE_RE =
  /\b(potion|scroll|ration|healer'?s kit|caltrops|torch|arrow|bolt|dart|oil|antitoxin|poison|vial|alchemist|acid|holy water|salve|elixir|balm|candle)\b/i
const QUEST_RE =
  /\b(sketch|page|letter|journal|key|contract|deed|map|sigil|ledger|note|document|seal|crest|medallion|locket|orders|missive)\b/i
const WEAPON_LEADING_QTY_RE = /^(\d+)\s+(.+)$/

function fmtSigned(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`
}

const FOCUS_PAREN_RE = /^(?:arcane|druidic)\s+focus\s*\(([^)]+)\)$/i
const SPELL_FOCUS_RE = /\b(arcane focus|holy symbol|druidic focus|component pouch)\b/i

function singularizeWeaponCandidate(name: string): string[] {
  const out: string[] = []
  const trimmed = name.trim()
  if (trimmed) out.push(trimmed)
  const paren = trimmed.match(FOCUS_PAREN_RE)
  if (paren && paren[1]?.trim()) out.push(paren[1].trim())
  const strippedMagic = trimmed.replace(/^\s*\+\d+\s*|\s*\(?\+\d+\)?\s*$/g, "").trim()
  if (strippedMagic && !out.includes(strippedMagic)) out.push(strippedMagic)
  const qtyMatch = strippedMagic.match(WEAPON_LEADING_QTY_RE)
  if (qtyMatch) {
    const rest = qtyMatch[2].trim()
    out.push(rest)
    if (rest.endsWith("s") && rest.length > 3) out.push(rest.slice(0, -1))
  } else if (strippedMagic.endsWith("s") && strippedMagic.length > 3) {
    out.push(strippedMagic.slice(0, -1))
  }
  return out
}

interface RawArmorDoc {
  name: string
  category?: string
  ac_display?: string
  ac_base?: number
  ac_add_dexmod?: boolean
  ac_cap_dexmod?: number | null
  grants_stealth_disadvantage?: boolean
  strength_score_required?: number | null
}

interface RawWeaponDoc {
  name: string
  is_simple?: boolean
  damage_dice?: string
  damage_type?: { name?: string }
  range?: number
  long_range?: number
  properties?: Array<{ property?: { name?: string; type?: string | null } }>
}

const armorDocCache = new Map<string, RawArmorDoc | null>()
const weaponInfoCache = new Map<string, { profile: WeaponProfile; raw?: RawWeaponDoc } | null>()

function lookupArmorDoc(item: InventoryItem): RawArmorDoc | null {
  const key = `${item.baseArmor ?? ""}::${item.name}`.toLowerCase()
  if (armorDocCache.has(key)) return armorDocCache.get(key)!
  const candidates = [item.baseArmor, item.name, item.name.replace(/^\s*\+\d+\s*|\s*\(?\+\d+\)?\s*$/g, "").trim()].filter(
    (x): x is string => Boolean(x),
  )
  for (const c of candidates) {
    try {
      const doc = findArmor2024(c) as RawArmorDoc | undefined
      if (doc && doc.name) {
        armorDocCache.set(key, doc)
        return doc
      }
    } catch {
      // ignore
    }
  }
  armorDocCache.set(key, null)
  return null
}

function lookupWeaponInfo(item: InventoryItem): { profile: WeaponProfile; raw?: RawWeaponDoc } | null {
  const key = `${item.baseWeapon ?? ""}::${item.name}`.toLowerCase()
  if (weaponInfoCache.has(key)) return weaponInfoCache.get(key)!
  const candidates = [
    ...(item.baseWeapon ? [item.baseWeapon] : []),
    ...singularizeWeaponCandidate(item.name),
  ]
  for (const c of candidates) {
    try {
      const profile = weaponProfile(c, { baseWeapon: item.baseWeapon })
      let raw: RawWeaponDoc | undefined
      try {
        raw = findWeapon2024(profile.name) as RawWeaponDoc
      } catch {
        // magic/homebrew weapon without base raw doc
      }
      const res = { profile, raw }
      weaponInfoCache.set(key, res)
      return res
    } catch {
      // not a weapon
    }
  }
  weaponInfoCache.set(key, null)
  return null
}

function isShieldItem(item: InventoryItem, armorDoc: RawArmorDoc | null): boolean {
  if (item.slot === "shield") return true
  if (armorDoc && /\bshield\b/i.test(armorDoc.name)) return true
  if (/\bshield\b/i.test(item.name) && !/\bspell|scroll|potion|of faith\b/i.test(item.name)) return true
  return false
}

export function inferEquipSlot(item: InventoryItem): EquipSlot | null {
  if (item.slot === "armor" || item.slot === "shield" || item.slot === "weapon" || item.slot === "accessory") {
    return item.slot
  }
  const armorDoc = lookupArmorDoc(item)
  if (isShieldItem(item, armorDoc)) return "shield"
  if (armorDoc) return "armor"
  if (lookupWeaponInfo(item)) return "weapon"
  if (SPELL_FOCUS_RE.test(item.name)) return "accessory"
  if (
    item.acBonus ||
    item.attackBonus ||
    item.damageBonus ||
    item.savingThrowBonus ||
    item.abilityCheckBonus ||
    item.abilityScores ||
    (item.resistances && item.resistances.length > 0)
  ) {
    return "accessory"
  }
  return null
}

export function classifyItemCategory(item: InventoryItem): ItemCategory {
  const slot = inferEquipSlot(item)
  if (slot) return slot
  if (QUEST_RE.test(item.name)) return "quest"
  if (CONSUMABLE_RE.test(item.name)) return "consumable"
  return "gear"
}

function averageDiceNotation(notation: string): number {
  const { count, sides, modifier } = parseDamageNotation(notation)
  if (count === 0) return modifier
  return count * ((sides + 1) / 2) + modifier
}

export function buildItemSpec(item: InventoryItem): ItemSpec {
  const slot = inferEquipSlot(item)
  const category = classifyItemCategory(item)
  const stats: string[] = []
  let subtitle = "Carried Gear"
  let notes: string | undefined
  let weaponKind: ItemSpec["weaponKind"]
  let isLight: boolean | undefined

  if (slot === "shield") {
    const bonus = 2 + (item.acBonus ?? 0)
    subtitle = "Shield · Off-Hand"
    stats.push(`+${bonus} AC`)
    if (item.acBonus) stats.push(`+${item.acBonus} Magic`)
  } else if (slot === "armor") {
    const doc = lookupArmorDoc(item)
    const cat = doc?.category ? `${doc.category.charAt(0).toUpperCase()}${doc.category.slice(1)} Armor` : "Armor"
    subtitle = cat
    if (doc?.ac_display) stats.push(`AC ${doc.ac_display}`)
    if (item.acBonus) stats.push(`${fmtSigned(item.acBonus)} Magic AC`)
    if (doc?.strength_score_required) stats.push(`STR ${doc.strength_score_required}+`)
    if (doc?.grants_stealth_disadvantage) stats.push("Stealth Disadv.")
  } else if (slot === "weapon") {
    const info = lookupWeaponInfo(item)
    const isArcaneStaffFocus = SPELL_FOCUS_RE.test(item.name)
    if (info) {
      const wp = info.profile
      const dmg = wp.damage.map(d => `${d.dice} ${d.type}${d.vs ? ` vs ${d.vs}` : ""}`).join(" + ")
      const isSimple = info.raw?.is_simple
      subtitle = isArcaneStaffFocus
        ? `Spellcasting Focus & ${wp.name}`
        : `${isSimple === true ? "Simple" : isSimple === false ? "Martial" : ""} ${wp.ranged ? "Ranged" : "Melee"} Weapon`.trim()
      stats.push(dmg)
      if (isArcaneStaffFocus) {
        stats.push("Replaces Material (M)")
        notes =
          "Functions as both a Quarterstaff and a Spellcasting Focus: replaces non-costly Material (M) spell components while held, and the same hand can perform Somatic (S) gestures."
      }
      if (wp.finesse) stats.push("Finesse")
      const propNames = (info.raw?.properties ?? [])
        .filter(p => p.property?.name && p.property?.type !== "Mastery")
        .map(p => p.property!.name!)
      const propLower = propNames.map(p => p.toLowerCase())
      if (wp.ranged) weaponKind = "ranged"
      else if (propLower.includes("two-handed")) weaponKind = "melee-2h"
      else weaponKind = "melee-1h"
      isLight = propLower.includes("light")
      for (const p of propNames) {
        if (p !== "Finesse" && !stats.includes(p)) stats.push(p)
      }
      if (wp.mastery) stats.push(`Mastery: ${wp.mastery.name}`)
      const totalBonus = item.attackBonus ?? wp.bonus
      if (totalBonus) stats.push(`${fmtSigned(totalBonus)} Magic`)
    } else {
      subtitle = "Weapon"
    }
  } else if (slot === "accessory") {
    if (SPELL_FOCUS_RE.test(item.name)) {
      subtitle = /\bholy symbol\b/i.test(item.name) ? "Divine Spellcasting Focus" : "Spellcasting Focus"
      stats.push("Replaces Material (M)")
      notes = /\bholy symbol\b/i.test(item.name)
        ? "Cleric/Paladin spellcasting focus: replaces non-costly Material (M) spell components while held, worn visibly, or emblazoned on a Shield."
        : "Replaces non-costly Material (M) spell components while held; the same hand can also perform Somatic (S) gestures for those spells."
    } else {
      subtitle = "Accessory / Wondrous"
    }
  } else if (category === "consumable") {
    subtitle = "Consumable / Ammo"
  } else if (category === "quest") {
    subtitle = "Clue / Document"
  }

  if (slot !== "armor" && slot !== "shield" && item.acBonus) stats.push(`${fmtSigned(item.acBonus)} AC`)
  if (slot !== "weapon" && item.attackBonus) stats.push(`${fmtSigned(item.attackBonus)} Attack`)
  if (slot !== "weapon" && item.damageBonus) stats.push(`${fmtSigned(item.damageBonus)} Damage`)
  if (item.savingThrowBonus) stats.push(`${fmtSigned(item.savingThrowBonus)} Saves`)
  if (item.abilityCheckBonus) stats.push(`${fmtSigned(item.abilityCheckBonus)} Checks`)
  if (item.abilityScores) {
    for (const [ab, val] of Object.entries(item.abilityScores)) {
      if (typeof val === "number") stats.push(`${ab.toUpperCase()} = ${val}`)
    }
  }
  if (item.resistances?.length) stats.push(`Resist: ${item.resistances.join(", ")}`)

  return {
    name: item.name,
    quantity: item.quantity ?? 1,
    equipped: item.equipped,
    slot,
    category,
    ...(weaponKind ? { weaponKind } : {}),
    ...(isLight !== undefined ? { isLight } : {}),
    subtitle,
    stats,
    ...(notes ? { notes } : {}),
  }
}

/* -- Proficiency & rule checks -- */

function hasArmorProficiency(character: Character, category: "light" | "medium" | "heavy" | "shield"): boolean {
  const joined = (character.proficiencies ?? []).join(" | ").toLowerCase()
  if (/\ball armor\b/.test(joined) && category !== "shield") return true
  if (category === "shield") return /\bshields?\b/.test(joined)
  if (category === "light") return /\blight\b.*\barmor\b|\blight and medium\b/.test(joined)
  if (category === "medium") return /\bmedium\b.*\barmor\b|\blight and medium\b/.test(joined)
  if (category === "heavy") return /\bheavy\b.*\barmor\b/.test(joined)
  return false
}

function hasWeaponProficiency(character: Character, profile: WeaponProfile, raw?: RawWeaponDoc): boolean {
  const joined = (character.proficiencies ?? []).join(" | ").toLowerCase()
  if (raw?.is_simple === true && /\bsimple weapons?\b/.test(joined)) return true
  if (raw?.is_simple === false) {
    if (/\bmartial weapons?\b/.test(joined)) {
      // Rogue 2024: "Martial weapons that have the Finesse or Light property"
      if (/\bmartial weapons?\s+that\s+have\s+the\s+finesse\s+or\s+light\b/.test(joined)) {
        const props = (raw.properties ?? []).map(p => (p.property?.name ?? "").toLowerCase())
        if (profile.finesse || props.includes("finesse") || props.includes("light")) return true
      } else {
        return true
      }
    }
  }
  const baseName = profile.name.toLowerCase()
  if (joined.includes(baseName)) return true
  // Fallback when raw doc is missing (e.g. homebrew weapon): treat simple-proficient characters as proficient if weapon is named
  if (raw === undefined && /\b(simple|martial)\s+weapons?\b/.test(joined)) return true
  return false
}

function isTwoHandedWeapon(raw?: RawWeaponDoc): boolean {
  const props = (raw?.properties ?? []).map(p => (p.property?.name ?? "").toLowerCase())
  return props.includes("two-handed") || props.includes("ammunition")
}

function hasStealthPriority(character: Character): boolean {
  const exp = (character.expertise ?? []).some(s => s.toLowerCase() === "stealth")
  const cls = (character.characterClass ?? "").toLowerCase()
  return exp || cls === "rogue" || cls === "ranger" || cls === "monk"
}

function isMasteredWeapon(character: Character, profile: WeaponProfile): boolean {
  const masteries = (character.weaponMasteries ?? []).map(m => m.trim().toLowerCase())
  if (!masteries.length) return false
  return (
    masteries.includes(profile.name.toLowerCase()) ||
    Boolean(profile.mastery?.weapon && masteries.includes(profile.mastery.weapon.toLowerCase()))
  )
}

function weaponMetrics(character: Character, item: InventoryItem, info: { profile: WeaponProfile; raw?: RawWeaponDoc }, proficient: boolean) {
  const wp = info.profile
  const mod = (a: Ability) => character.abilityModifier(a)
  const ability: Ability = wp.finesse ? (mod("dex") > mod("str") ? "dex" : "str") : wp.ranged ? "dex" : "str"
  const magicAtk = item.attackBonus ?? wp.bonus
  const magicDmg = item.damageBonus ?? wp.bonus
  const toHit = mod(ability) + (proficient ? character.proficiencyBonus : 0) + magicAtk
  const baseDice = wp.damage[0]?.dice ?? "1d4"
  const extraAvg = wp.damage.slice(1).filter(d => !d.vs).reduce((sum, d) => sum + averageDiceNotation(d.dice), 0)
  const avgDmg = Math.max(1, averageDiceNotation(baseDice) + mod(ability) + magicDmg + extraAvg)
  const mastered = isMasteredWeapon(character, wp)
  return { ability, toHit, avgDmg, baseDice, magicAtk, magicDmg, mastered }
}

/** Clones a Character cleanly in memory for zero-side-effect equip simulation. */
function cloneCharacter(character: Character): Character {
  return Character.fromJSON(JSON.parse(JSON.stringify(character.toJSON())))
}

/** Finds the equipped item in `slot` that `candidate` would replace (or compare against). */
function findComparisonTarget(character: Character, candidate: InventoryItem, slot: EquipSlot): InventoryItem | null {
  const equippedInSlot = character.inventory.filter(i => {
    if (!i.equipped || i === candidate) return false
    return inferEquipSlot(i) === slot
  })
  if (equippedInSlot.length === 0) return null
  if (slot === "armor" || slot === "shield") return equippedInSlot[0]
  if (slot === "weapon") {
    // Compare ranged against equipped ranged, melee against equipped melee; else oldest/weakest equipped weapon
    const candInfo = lookupWeaponInfo(candidate)
    const sameRange = candInfo
      ? equippedInSlot.find(i => {
          const info = lookupWeaponInfo(i)
          return info && info.profile.ranged === candInfo.profile.ranged
        })
      : undefined
    if (sameRange) return sameRange
    // If fewer than 2 weapons are equipped and range differs (e.g. equipping a bow alongside a dagger), it fills the 2nd weapon slot rather than replacing
    if (equippedInSlot.length < 2) return null
    return [...equippedInSlot].sort((a, b) => (a.equippedAt ?? 0) - (b.equippedAt ?? 0))[0]
  }
  return null
}

/**
 * Evaluates equipping `candidate` on `character` by simulating the real 5e sheet mechanics
 * (`withArmorRefresh`, `effectiveAC`, `weaponProfile`, proficiencies, STR reqs, Stealth, saves).
 */
export function evaluateItemForCharacter(character: Character, candidate: InventoryItem): ItemComparison | null {
  const slot = inferEquipSlot(candidate)
  if (!slot) return null

  const warnings: string[] = []
  let proficient = true
  const replacesItem = findComparisonTarget(character, candidate, slot)
  const replaces = replacesItem ? buildItemSpec(replacesItem) : null

  // Simulation: clone character, ensure candidate is equipped with explicit slot, and run real AC refresh
  const sim = cloneCharacter(character)
  const normalizedCand: InventoryItem = { ...candidate, slot }
  const existingIdx =
    sim.inventory.findIndex(i => i.name.toLowerCase() === candidate.name.toLowerCase() && !i.equipped) >= 0
      ? sim.inventory.findIndex(i => i.name.toLowerCase() === candidate.name.toLowerCase() && !i.equipped)
      : sim.inventory.findIndex(i => i.name.toLowerCase() === candidate.name.toLowerCase())
  if (existingIdx >= 0) {
    sim.inventory[existingIdx] = { ...sim.inventory[existingIdx], ...normalizedCand }
    // Ensure existing equipped items in the same slot also carry explicit `slot` so makeRoomInSlot evicts accurately
    for (const it of sim.inventory) {
      if (it.equipped && !it.slot) {
        const inf = inferEquipSlot(it)
        if (inf) it.slot = inf
      }
    }
    if (!sim.inventory[existingIdx].equipped) {
      withArmorRefresh(sim, normalizedCand.name, () => sim.equipItem(normalizedCand.name, existingIdx))
    }
  } else {
    for (const it of sim.inventory) {
      if (it.equipped && !it.slot) {
        const inf = inferEquipSlot(it)
        if (inf) it.slot = inf
      }
    }
    withArmorRefresh(sim, normalizedCand.name, () => sim.addItem({ ...normalizedCand, equipped: true }))
  }

  const deltas: ComparisonDelta[] = []
  let scoreDelta = 0
  const badgeParts: string[] = []

  // 1. Armor / Shield checks & AC delta
  const beforeAC = character.effectiveAC()
  const afterAC = sim.effectiveAC()
  const acDiff = afterAC - beforeAC

  if (slot === "armor") {
    const doc = lookupArmorDoc(candidate)
    const cat = (doc?.category?.toLowerCase() as "light" | "medium" | "heavy" | undefined) ?? "light"
    proficient = hasArmorProficiency(character, cat)
    if (!proficient) {
      warnings.push(`Not proficient in ${cat} armor (disadvantage on STR/DEX rolls & blocks spellcasting)`)
    }
    const effStr = sim.effectiveAbilityScores().str
    if (doc?.strength_score_required && effStr < doc.strength_score_required) {
      warnings.push(`Requires STR ${doc.strength_score_required} (has ${effStr}; -10 ft speed)`)
      scoreDelta -= 8
    }
    if (doc?.grants_stealth_disadvantage) {
      if (hasStealthPriority(character)) {
        warnings.push("Imposes Disadvantage on Stealth (conflicts with Stealth focus)")
        scoreDelta -= 12
      } else {
        warnings.push("Imposes Disadvantage on Stealth checks")
        scoreDelta -= 1.5
      }
    }
  } else if (slot === "shield") {
    proficient = hasArmorProficiency(character, "shield")
    if (!proficient) {
      warnings.push("Not proficient with Shields (disadvantage on STR/DEX rolls & blocks spellcasting)")
    }
    const equippedTwoHanded = character.inventory.find(i => {
      if (!i.equipped || inferEquipSlot(i) !== "weapon") return false
      const w = lookupWeaponInfo(i)
      return w && isTwoHandedWeapon(w.raw)
    })
    if (equippedTwoHanded) {
      warnings.push(`Conflicts with two-handed weapon (${equippedTwoHanded.name})`)
      scoreDelta -= 3
    }
  }

  if (acDiff !== 0 || slot === "armor" || slot === "shield") {
    deltas.push({
      label: "AC",
      before: String(beforeAC),
      after: String(afterAC),
      diff: fmtSigned(acDiff),
      tone: acDiff > 0 ? "up" : acDiff < 0 ? "down" : "neutral",
    })
    scoreDelta += acDiff * 10
    if (acDiff !== 0) badgeParts.push(`${fmtSigned(acDiff)} AC`)
  }

  // 2. Weapon evaluation
  if (slot === "weapon") {
    const candInfo = lookupWeaponInfo(candidate)
    if (candInfo) {
      proficient = hasWeaponProficiency(character, candInfo.profile, candInfo.raw)
      if (!proficient) {
        warnings.push(`Not proficient with ${candInfo.profile.name} (no +${character.proficiencyBonus} prof bonus)`)
      }
      const hasShield = character.inventory.some(i => i.equipped && inferEquipSlot(i) === "shield")
      if (hasShield && isTwoHandedWeapon(candInfo.raw)) {
        warnings.push("Two-Handed (cannot use while holding a Shield)")
        scoreDelta -= 4
      }
      const candM = weaponMetrics(sim, candidate, candInfo, proficient)
      const repInfo = replacesItem ? lookupWeaponInfo(replacesItem) : null
      const repProf = repInfo ? hasWeaponProficiency(character, repInfo.profile, repInfo.raw) : false
      const repM = replacesItem && repInfo ? weaponMetrics(character, replacesItem, repInfo, repProf) : null

      if (repM) {
        const atkDiff = candM.toHit - repM.toHit
        const dmgDiff = Number((candM.avgDmg - repM.avgDmg).toFixed(1))
        deltas.push({
          label: `Attack (${candM.ability.toUpperCase()})`,
          before: fmtSigned(repM.toHit),
          after: fmtSigned(candM.toHit),
          diff: fmtSigned(atkDiff),
          tone: atkDiff > 0 ? "up" : atkDiff < 0 ? "down" : "neutral",
        })
        deltas.push({
          label: "Avg Damage",
          before: repM.avgDmg.toFixed(1),
          after: candM.avgDmg.toFixed(1),
          diff: `${dmgDiff >= 0 ? "+" : ""}${dmgDiff.toFixed(1)}`,
          tone: dmgDiff > 0 ? "up" : dmgDiff < 0 ? "down" : "neutral",
        })
        scoreDelta += atkDiff * 6 + dmgDiff * 3
        if (atkDiff > 0) badgeParts.push(`${fmtSigned(atkDiff)} Atk`)
        if (dmgDiff > 0) badgeParts.push(`+${dmgDiff.toFixed(dmgDiff % 1 === 0 ? 0 : 1)} dmg`)
        if (candM.mastered && !repM.mastered) {
          scoreDelta += 3
          deltas.push({ label: "Mastery", before: "None", after: candInfo.profile.mastery?.name ?? "Mastered", diff: "★", tone: "up" })
        } else if (!candM.mastered && repM.mastered) {
          scoreDelta -= 3
          deltas.push({ label: "Mastery", before: repInfo?.profile.mastery?.name ?? "Mastered", after: "None", diff: "−", tone: "warn" })
        }
      } else {
        deltas.push({
          label: `Attack (${candM.ability.toUpperCase()})`,
          before: "—",
          after: fmtSigned(candM.toHit),
          diff: fmtSigned(candM.toHit),
          tone: proficient ? "up" : "warn",
        })
        deltas.push({
          label: "Avg Damage",
          before: "—",
          after: `${candM.avgDmg.toFixed(1)} (${candM.baseDice})`,
          diff: `+${candM.avgDmg.toFixed(1)}`,
          tone: proficient ? "up" : "warn",
        })
        if (candM.mastered) {
          deltas.push({ label: "Mastery", before: "—", after: candInfo.profile.mastery?.name ?? "Mastered", diff: "★", tone: "up" })
        }
        // Equipping into an empty weapon slot is an upgrade if proficient
        scoreDelta += proficient ? Math.max(2, candM.toHit * 1.2 + candM.avgDmg * 0.8 + (candM.mastered ? 3 : 0)) : -10
        if (proficient) badgeParts.push(`${fmtSigned(candM.toHit)} / ${candM.baseDice}`)
      }
    }
  }

  // 3. Saves, ability checks, ability score floors, resistances (accessories & magic items)
  const beforeSaves = character.equipmentSavingThrowBonus()
  const afterSaves = sim.equipmentSavingThrowBonus()
  const saveDiff = afterSaves - beforeSaves
  if (saveDiff !== 0) {
    deltas.push({
      label: "All Saves",
      before: fmtSigned(beforeSaves),
      after: fmtSigned(afterSaves),
      diff: fmtSigned(saveDiff),
      tone: saveDiff > 0 ? "up" : "down",
    })
    scoreDelta += saveDiff * 8
    if (saveDiff > 0) badgeParts.push(`${fmtSigned(saveDiff)} Saves`)
  }

  const beforeChecks = character.equipmentAbilityCheckBonus()
  const afterChecks = sim.equipmentAbilityCheckBonus()
  const checkDiff = afterChecks - beforeChecks
  if (checkDiff !== 0) {
    deltas.push({
      label: "All Checks",
      before: fmtSigned(beforeChecks),
      after: fmtSigned(afterChecks),
      diff: fmtSigned(checkDiff),
      tone: checkDiff > 0 ? "up" : "down",
    })
    scoreDelta += checkDiff * 5
    if (checkDiff > 0) badgeParts.push(`${fmtSigned(checkDiff)} Checks`)
  }

  const beforeScores: AbilityScores = character.effectiveAbilityScores()
  const afterScores: AbilityScores = sim.effectiveAbilityScores()
  for (const ab of ["str", "dex", "con", "int", "wis", "cha"] as const) {
    const diff = afterScores[ab] - beforeScores[ab]
    if (diff !== 0) {
      deltas.push({
        label: ab.toUpperCase(),
        before: String(beforeScores[ab]),
        after: String(afterScores[ab]),
        diff: fmtSigned(diff),
        tone: diff > 0 ? "up" : "down",
      })
      scoreDelta += diff * 4
      if (diff > 0) badgeParts.push(`${ab.toUpperCase()} ${afterScores[ab]}`)
    }
  }

  const beforeRes = new Set(character.resistances())
  const newRes = sim.resistances().filter(r => !beforeRes.has(r))
  if (newRes.length > 0) {
    deltas.push({
      label: "Resistance",
      before: "—",
      after: newRes.join(", "),
      diff: `+${newRes.length}`,
      tone: "up",
    })
    scoreDelta += newRes.length * 7
    badgeParts.push(`Resist ${newRes[0]}`)
  }

  // Hard proficiency penalty for non-proficient armor/shields (blocks spellcasting!)
  if (!proficient) {
    scoreDelta = slot === "armor" || slot === "shield" ? -100 : Math.min(scoreDelta - 15, -5)
  }

  const verdict: ItemComparison["verdict"] = !proficient
    ? "unusable"
    : scoreDelta > 0.25
      ? "upgrade"
      : scoreDelta < -0.25
        ? "downgrade"
        : "sidegrade"

  const shortBadge = verdict === "upgrade" && badgeParts.length > 0 ? badgeParts.slice(0, 2).join(", ") : undefined

  return {
    characterName: character.name,
    slot,
    proficient,
    warnings,
    replaces,
    deltas,
    scoreDelta: Number(scoreDelta.toFixed(2)),
    verdict,
    ...(shortBadge ? { shortBadge } : {}),
  }
}

/**
 * Builds the full Party Armory view (every item carried across the party, per-hero side-by-side
 * comparisons, conflict-free Best-Fit badges derived from the optimizer, and Optimize Party proposals).
 */
export function buildPartyArmory(party: Character[], inCombat = false): PartyArmoryPayload {
  const proposals = proposePartyLoadout(party)
  const proposalByItemId = new Map(proposals.map(p => [p.itemId, p]))
  const items: PartyArmoryItem[] = []

  for (const owner of party) {
    for (let idx = 0; idx < owner.inventory.length; idx++) {
      const item = owner.inventory[idx]
      const itemId = `${owner.name}::${idx}::${item.name}`
      const spec = buildItemSpec(item)
      const comparisons: Record<string, ItemComparison> = {}

      if (spec.slot) {
        for (const member of party) {
          const cmp = evaluateItemForCharacter(member, item)
          if (cmp) comparisons[member.name] = cmp
        }
      }

      // Only badge an item as Best-Fit / Upgrade if the conflict-free optimizer actually picked it!
      // That prevents weaker/redundant loot (e.g. a Spear or spare Scimitar) from all glowing as "best"
      // just because a character hasn't equipped their starting weapon yet.
      const win = proposalByItemId.get(itemId)
      const best = win
        ? {
            characterName: win.toCharacter,
            shortBadge: win.shortBadge,
            scoreDelta: win.scoreDelta,
            isOwner: win.fromCharacter === win.toCharacter,
          }
        : null

      items.push({
        id: itemId,
        itemIndex: idx,
        owner: owner.name,
        item,
        spec,
        comparisons,
        bestFor: best,
      })
    }
  }

  return { items, proposals, inCombat }
}

/**
 * Computes a conflict-free set of recommended equips & transfers across the party.
 * Uses iterative greedy best-gain simulation on cloned sheets so two heroes never claim the same item
 * and multi-item upgrades (e.g. Armor + Shield) compose accurately.
 */
export function proposePartyLoadout(party: Character[]): LoadoutProposal[] {
  const sims = new Map(party.map(c => [c.name, cloneCharacter(c)]))
  const usedItems = new Set<string>()
  // Track original inventory indices per owner so proposal.itemId maps 1:1 back to PartyArmoryItem.id
  const originalInventory = new Map(
    party.map(c => [c.name, c.inventory.map((item, idx) => ({ item, itemId: `${c.name}::${idx}::${item.name}` }))]),
  )
  const proposals: LoadoutProposal[] = []

  // Consider up to 12 greedy highest-gain upgrades across unequipped items held by any party member
  for (let round = 0; round < 12; round++) {
    let bestPick: {
      itemId: string
      fromName: string
      toName: string
      item: InventoryItem
      cmp: ItemComparison
    } | null = null

    for (const [ownerName, entries] of originalInventory.entries()) {
      for (const { item, itemId } of entries) {
        if (item.equipped) continue
        if (usedItems.has(itemId)) continue
        const slot = inferEquipSlot(item)
        if (!slot) continue

        for (const [targetName, targetSim] of sims.entries()) {
          const cmp = evaluateItemForCharacter(targetSim, item)
          if (!cmp || cmp.verdict !== "upgrade" || cmp.scoreDelta <= 0.5) continue
          // Weapon slot sanity:
          // - Don't fill a 2nd weapon slot on pure arcane casters (Wizard/Sorcerer) who rely on cantrips
          // - Don't transfer a mundane weapon just to fill a 2nd slot when the recipient already has a weapon
          if (slot === "weapon" && !cmp.replaces) {
            const equippedWeapons = targetSim.inventory.filter(x => x.equipped && inferEquipSlot(x) === "weapon")
            const cls = (targetSim.characterClass ?? "").toLowerCase()
            const isPureCaster = cls === "wizard" || cls === "sorcerer"
            if (isPureCaster && equippedWeapons.length >= 1) continue
            if (equippedWeapons.length >= 1 && ownerName !== targetName && (item.attackBonus ?? 0) === 0) continue
          }
          // Prefer keeping item on current owner on ties
          const weighted = cmp.scoreDelta + (ownerName === targetName ? 0.5 : 0)
          const bestWeighted = bestPick ? bestPick.cmp.scoreDelta + (bestPick.fromName === bestPick.toName ? 0.5 : 0) : -Infinity
          if (weighted > bestWeighted) {
            bestPick = { itemId, fromName: ownerName, toName: targetName, item, cmp }
          }
        }
      }
    }

    if (!bestPick) break
    usedItems.add(bestPick.itemId)

    const { itemId, fromName, toName, item, cmp } = bestPick
    const reasonParts = cmp.deltas
      .filter(d => d.tone === "up" || d.tone === "down")
      .map(d => `${d.label} ${d.before} → ${d.after} (${d.diff})`)
    proposals.push({
      id: `prop-${proposals.length + 1}-${fromName}-${toName}-${item.name}`,
      itemId,
      itemName: item.name,
      fromCharacter: fromName,
      toCharacter: toName,
      slot: cmp.slot,
      replacesName: cmp.replaces?.name ?? null,
      reason: reasonParts.length ? reasonParts.join(" · ") : (cmp.shortBadge ?? "Upgrade"),
      shortBadge: cmp.shortBadge || "Upgrade",
      warnings: cmp.warnings,
      scoreDelta: cmp.scoreDelta,
    })

    // Apply onto cloned sims so subsequent proposals reflect the new state!
    const fromSim = sims.get(fromName)!
    const toSim = sims.get(toName)!
    const normalized: InventoryItem = { ...item, slot: cmp.slot }
    if (fromName === toName) {
      const idx = toSim.inventory.findIndex(x => x.name === item.name && !x.equipped)
      if (idx >= 0) {
        toSim.inventory[idx].slot = cmp.slot
        for (const it of toSim.inventory) {
          if (it.equipped && !it.slot) {
            const inf = inferEquipSlot(it)
            if (inf) it.slot = inf
          }
        }
        withArmorRefresh(toSim, item.name, () => toSim.equipItem(item.name))
      }
    } else {
      withArmorRefresh(fromSim, item.name, () => fromSim.removeItem(item.name, 1))
      for (const it of toSim.inventory) {
        if (it.equipped && !it.slot) {
          const inf = inferEquipSlot(it)
          if (inf) it.slot = inf
        }
      }
      withArmorRefresh(toSim, item.name, () => toSim.addItem({ ...normalized, quantity: undefined, equipped: true }))
    }
  }

  return proposals
}

/* -- Live atomic mutations for Party Sheet UI tools -- */

function ensureSlotTagsOnEquipped(character: Character): void {
  let hasMain = character.inventory.some(i => i.equipped && i.slot === "weapon" && i.hand === "main")
  let hasOff = character.inventory.some(i => i.equipped && (i.slot === "shield" || (i.slot === "weapon" && i.hand === "off")))
  for (const it of character.inventory) {
    if (!it.equipped) continue
    if (!it.slot) {
      const inf = inferEquipSlot(it)
      if (inf) it.slot = inf
    }
    if (it.slot === "weapon" && !it.hand) {
      const info = lookupWeaponInfo(it)
      if (info?.profile.ranged) {
        it.hand = "ranged"
      } else if (!hasMain) {
        it.hand = "main"
        hasMain = true
      } else if (!hasOff) {
        it.hand = "off"
        hasOff = true
      } else {
        it.hand = "main"
      }
    }
  }
}

function resolveWeaponHandAndTwoHanded(
  character: Character,
  entry: InventoryItem,
  requestedHand?: "main" | "off" | "ranged",
): { hand?: "main" | "off" | "ranged"; twoHanded: boolean } {
  const info = lookupWeaponInfo(entry)
  if (!info) return { hand: requestedHand, twoHanded: false }
  const props = (info.raw?.properties ?? []).map(p => (p.property?.name ?? "").toLowerCase())
  const twoHanded = !info.profile.ranged && props.includes("two-handed")
  if (info.profile.ranged) return { hand: "ranged", twoHanded: false }
  if (twoHanded) return { hand: "main", twoHanded: true }
  if (requestedHand === "main" || requestedHand === "off") return { hand: requestedHand, twoHanded: false }
  // Default for 1H melee when no hand requested: Main Hand unless Main Hand is full and Off-Hand is open
  const mainOccupied = character.inventory.some(i => i !== entry && i.equipped && i.slot === "weapon" && i.hand === "main")
  const offOccupied = character.inventory.some(
    i => i !== entry && i.equipped && (i.slot === "shield" || (i.slot === "weapon" && i.hand === "off")),
  )
  return { hand: mainOccupied && !offOccupied ? "off" : "main", twoHanded: false }
}

export function equipPartyItem(
  characterName: string,
  itemName: string,
  equipped: boolean,
  encounter: Encounter | null = null,
  indexOrOptions?: number | { itemIndex?: number; hand?: "main" | "off" | "ranged" },
): { line: string; character: string; item: string; equipped: boolean; hand?: string; unequipped: string[]; effectiveAC: number } {
  const opts = typeof indexOrOptions === "number" ? { itemIndex: indexOrOptions } : (indexOrOptions ?? {})
  const character = loadOrThrow(characterName)
  const resolvedIndex =
    opts.itemIndex !== undefined &&
    opts.itemIndex >= 0 &&
    opts.itemIndex < character.inventory.length &&
    character.inventory[opts.itemIndex].name.toLowerCase() === itemName.toLowerCase()
      ? opts.itemIndex
      : equipped
        ? character.inventory.findIndex(i => i.name.toLowerCase() === itemName.toLowerCase() && !i.equipped)
        : character.inventory.findIndex(i => i.name.toLowerCase() === itemName.toLowerCase() && i.equipped)
  const fallbackIndex = resolvedIndex >= 0 ? resolvedIndex : character.inventory.findIndex(i => i.name.toLowerCase() === itemName.toLowerCase())
  const entry = fallbackIndex >= 0 ? character.inventory[fallbackIndex] : undefined
  if (!entry) throw new Error(`"${itemName}" is not in ${character.name}'s inventory.`)
  const inferred = inferEquipSlot(entry)
  if (equipped && !entry.slot && inferred) entry.slot = inferred
  ensureSlotTagsOnEquipped(character)

  const weaponOpts = equipped && entry.slot === "weapon"
    ? resolveWeaponHandAndTwoHanded(character, entry, opts.hand)
    : { hand: undefined, twoHanded: false }

  let unequipped: string[] = []
  withArmorRefresh(character, entry.name, () => {
    if (equipped) {
      unequipped = character.equipItem(entry.name, {
        index: fallbackIndex,
        hand: weaponOpts.hand,
        twoHanded: weaponOpts.twoHanded,
      }).unequipped
    } else {
      character.unequipItem(entry.name, fallbackIndex)
    }
  })
  save(character)
  syncEncounterCombatant(encounter, character)

  const handLabel = weaponOpts.hand === "main" ? " in Main Hand" : weaponOpts.hand === "off" ? " in Off-Hand" : weaponOpts.hand === "ranged" ? " in Ranged" : ""
  const swapText = unequipped.length ? ` (unequipped ${unequipped.join(", ")})` : ""
  const line = `${character.name} ${equipped ? "equipped" : "unequipped"} ${entry.name}${handLabel}${swapText} — AC ${character.effectiveAC()}`
  return { line, character: character.name, item: entry.name, equipped, ...(weaponOpts.hand ? { hand: weaponOpts.hand } : {}), unequipped, effectiveAC: character.effectiveAC() }
}

export function transferPartyItem(
  fromName: string,
  toName: string,
  itemName: string,
  options: { equip?: boolean; quantity?: number; itemIndex?: number; hand?: "main" | "off" | "ranged" } = {},
  encounter: Encounter | null = null,
): { line: string; from: string; to: string; item: string; equipped: boolean; unequipped: string[] } {
  if (fromName.trim().toLowerCase() === toName.trim().toLowerCase()) {
    if (options.equip !== undefined) {
      const res = equipPartyItem(fromName, itemName, options.equip, encounter, { itemIndex: options.itemIndex, hand: options.hand })
      return { line: res.line, from: res.character, to: res.character, item: res.item, equipped: res.equipped, unequipped: res.unequipped }
    }
    throw new Error(`"${fromName}" already holds "${itemName}".`)
  }
  const from = loadOrThrow(fromName)
  const to = loadOrThrow(toName)
  const idx =
    options.itemIndex !== undefined &&
    options.itemIndex >= 0 &&
    options.itemIndex < from.inventory.length &&
    from.inventory[options.itemIndex].name.toLowerCase() === itemName.toLowerCase()
      ? options.itemIndex
      : from.inventory.findIndex(i => i.name.toLowerCase() === itemName.toLowerCase() && !i.equipped) >= 0
        ? from.inventory.findIndex(i => i.name.toLowerCase() === itemName.toLowerCase() && !i.equipped)
        : from.inventory.findIndex(i => i.name.toLowerCase() === itemName.toLowerCase())
  const sourceItem = idx >= 0 ? from.inventory[idx] : undefined
  if (!sourceItem) throw new Error(`"${itemName}" is not in ${from.name}'s inventory.`)

  const available = sourceItem.quantity ?? 1
  const moveQty = options.quantity !== undefined ? Math.min(available, Math.max(1, options.quantity)) : (options.equip ? 1 : available)
  const inferredSlot = inferEquipSlot(sourceItem)
  const { equipped: _oldEq, equippedAt: _oldAt, hand: _oldHand, quantity: _oldQty, ...itemPayload } = sourceItem
  ensureSlotTagsOnEquipped(from)
  ensureSlotTagsOnEquipped(to)
  const weaponOpts = options.equip && inferredSlot === "weapon"
    ? resolveWeaponHandAndTwoHanded(to, sourceItem, options.hand)
    : { hand: undefined, twoHanded: false }
  const transferPayload: Omit<InventoryItem, "equipped"> = {
    ...itemPayload,
    ...(inferredSlot ? { slot: inferredSlot } : {}),
    ...(weaponOpts.hand ? { hand: weaponOpts.hand } : {}),
    ...(moveQty > 1 ? { quantity: moveQty } : {}),
  }

  let unequipped: string[] = []
  withArmorRefresh(from, sourceItem.name, () => from.removeItem(sourceItem.name, moveQty, idx))
  withArmorRefresh(to, sourceItem.name, () => {
    const added = to.addItem({ ...transferPayload, equipped: false })
    if (options.equip) {
      const addedIdx = to.inventory.length - 1
      unequipped = to.equipItem(sourceItem.name, { index: addedIdx, hand: weaponOpts.hand, twoHanded: weaponOpts.twoHanded }).unequipped
    } else {
      unequipped = added.unequipped
    }
  })

  save(from)
  save(to)
  syncEncounterCombatant(encounter, from)
  syncEncounterCombatant(encounter, to)

  const qtyText = moveQty > 1 ? ` ×${moveQty}` : ""
  const eqText = options.equip ? ` and equipped it${unequipped.length ? ` (swapped ${unequipped.join(", ")})` : ""}` : ""
  const line = `Transferred ${sourceItem.name}${qtyText} from ${from.name} to ${to.name}${eqText}.`
  return { line, from: from.name, to: to.name, item: sourceItem.name, equipped: Boolean(options.equip), unequipped }
}

export function applyPartyLoadoutActions(
  actions: Array<{ fromCharacter: string; toCharacter: string; itemName: string }>,
  encounter: Encounter | null = null,
): { line: string; applied: string[]; skipped: string[] } {
  const applied: string[] = []
  const skipped: string[] = []
  for (const act of actions) {
    try {
      if (act.fromCharacter.trim().toLowerCase() === act.toCharacter.trim().toLowerCase()) {
        const res = equipPartyItem(act.toCharacter, act.itemName, true, encounter)
        applied.push(res.line)
      } else {
        const res = transferPartyItem(act.fromCharacter, act.toCharacter, act.itemName, { equip: true, quantity: 1 }, encounter)
        applied.push(res.line)
      }
    } catch (err) {
      skipped.push(`${act.itemName} (${act.fromCharacter} → ${act.toCharacter}): ${(err as Error).message}`)
    }
  }
  const line = applied.length
    ? `Applied ${applied.length} loadout update${applied.length === 1 ? "" : "s"}` + (skipped.length ? ` (${skipped.length} skipped)` : "")
    : `No loadout updates applied`
  return { line, applied, skipped }
}
