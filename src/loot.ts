/** Pure loot-generation logic built on srd.ts's/srd2024.ts's cached SRD data. No MCP/transport imports. */

import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"
import type { Character } from "./character.js"
import { rollNotation, uniformPick, weightedPick, type Rng } from "./dice.js"
import { keepFor, type Pick as RecentPick } from "./recentPicks.js"
import type { EncounterDifficulty } from "./encounter.js"
import { findEquipment, listEquipment, listMagicItems } from "./srd.js"
import { ammunitionFor, findEquipment2024, listArmorNames2024, listEquipment2024, listMagicItems2024, listWeapons2024, magicItemUseLookup, spellsOfLevel2024, type ArmorKind, type MagicItemUse } from "./srd2024.js"

export type Rarity = "Common" | "Uncommon" | "Rare" | "Very Rare" | "Legendary" | "Artifact"
export type MagicItemRuleset = "2014" | "2024"

/** One looted item. `name` stays the catalog name (srd_lookup finds it); a spell scroll adds its rolled `spell`. */
export interface LootItem {
  name: string
  ruleset: MagicItemRuleset
  rarity?: Rarity
  homebrew?: true
  spell?: string
  /** A worthless keepsake from lootTables().trinkets: no catalog entry, so it goes on a sheet as a plain item. */
  trinket?: true
}

/** The name a looted item goes on a sheet under: "Spell Scroll: Sleep" for a scroll, else its catalog name. */
export const inventoryName = (item: { name: string; spell?: string }) => (item.spell ? `${item.name}: ${item.spell}` : item.name)

/**
 * A spell scroll's spell level: the 2014 "Spell Scroll (3rd)" from its brackets ("Cantrip" is 0), the
 * 2024 "Spell Scroll" (only ever Common here) a 50/50 cantrip or level 1. Undefined for anything else.
 */
export function scrollSpellLevel(name: string, rng: Rng = Math.random): number | undefined {
  const match = /^Spell Scroll(?: \((Cantrip|\d)\w*\))?$/.exec(name)
  if (!match) return undefined
  if (!match[1]) return rng() < 0.5 ? 0 : 1
  return match[1] === "Cantrip" ? 0 : Number(match[1])
}

interface LootTables {
  /**
   * Rarity weights by party level, one row per tier of play (levels 1-4, 5-10, 11-16, 17-20). A rarity
   * missing from a row can't roll at that level. "Varies" and "Artifact" never roll.
   */
  rarityWeightsByTier: { maxLevel: number; weights: Partial<Record<Rarity, number>> }[]
  /** Body coins in gp: the row with the highest minCR at or below the creature's CR, dice times multiplier. */
  creatureCoins: { minCR: number; dice: string; multiplier: number }[]
  /** Equipment categories (2014 and 2024 names) generateEquipmentLoot never returns: mounts and vehicles. */
  equipmentExcludedCategories: string[]
  /** generate_hoard: dice by size, coins and valuable values by tier, and gem/art descriptions by gp value. */
  hoard: {
    sizeWeights: Record<HoardSize, number>
    valuableCount: Record<HoardSize, string>
    magicItemCount: Record<HoardSize, string>
    tiers: { maxLevel: number; coins: Record<HoardSize, { dice: string; multiplier: number }>; valuableValues: number[] }[]
    valuables: Record<string, string[]>
  }
  /** How much likelier a magic item family (and variant) some party member can use is than one nobody can. */
  usableWeight: number
  /** The chance a body that would carry nothing at all (beasts and swarms excepted) has one of `trinkets`. */
  trinketChance: number
  trinkets: string[]
  /** end_encounter's spoils: the hoard size a won fight of each difficulty leaves, or null for none. */
  spoilsByDifficulty: Record<EncounterDifficulty, HoardSize | null>
}

let tables: LootTables | undefined
/** lore/loot-tables.json, read once. Our own numbers: the SRD has no treasure tables. */
export function lootTables(): LootTables {
  tables ??= readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/loot-tables.json"))
  return tables!
}

/**
 * How often a magic item comes from the player's homebrew when both homebrew and the SRD have one
 * of the rolled rarity. The SRD's list is thin (one 2024 Common), so the blend leans homebrew.
 * shortcut: one fixed share; make it a campaign setting if a player ever wants a different mix.
 */
const HOMEBREW_SHARE = 0.75

/** The 2024 SRD files these under equipment, so its magic-items folder has only one Common item. */
const COMMON_2024_EXTRAS: { name: string; rarity: string; homebrew?: true }[] = [{ name: "Potion of Healing", rarity: "Common" }, { name: "Spell Scroll", rarity: "Common" }]

/** "Holy Avenger (Longsword)" -> "Holy Avenger": the 2024 SRD lists one entry per base weapon or armor. */
const itemFamily = (name: string) => name.replace(/ \(.*\)$/, "")

/** What one character can use, read from their sheet: class, weapon proficiencies ("simple", "martial", lowercase weapon names) and armor training. */
export interface UseProfile {
  characterClass: string
  weapons: string[]
  armor: ArmorKind[]
}

/**
 * Reads "Weapon Proficiencies: Simple weapons" / "Armor Training: Medium armor and Shields"-style lines.
 * shortcut: "Martial weapons that have the Light property"-style limits count as all martial; fine for a weight, not for a gate.
 */
export function useProfile(character: Pick<Character, "characterClass" | "proficiencies">): UseProfile {
  const weapons = new Set<string>()
  const armor = new Set<ArmorKind>()
  const weaponNames = listWeapons2024().map(n => n.toLowerCase())
  for (const line of character.proficiencies ?? []) {
    const [label, rest = ""] = line.toLowerCase().split(/:(.*)/)
    if (label.includes("weapon")) {
      if (rest.includes("simple")) weapons.add("simple")
      if (rest.includes("martial")) weapons.add("martial")
      for (const name of weaponNames) if (rest.includes(name)) weapons.add(name)
    } else if (label.includes("armor")) {
      for (const kind of ["light", "medium", "heavy", "shield"] as const) if (rest.includes(kind)) armor.add(kind)
    }
  }
  return { characterClass: (character.characterClass ?? "").toLowerCase(), weapons: [...weapons], armor: [...armor] }
}

/** Whether this character meets every limit magicItemUse found (none means anyone can). */
export function canUse(profile: UseProfile, use: MagicItemUse | undefined): boolean {
  const weapon = use?.weapon
  return (
    (!weapon || profile.weapons.includes(weapon.martial ? "martial" : "simple") || profile.weapons.includes(weapon.name.toLowerCase())) &&
    (!use?.armor || profile.armor.includes(use.armor)) &&
    (!use?.classes || use.classes.some(c => profile.characterClass.includes(c.toLowerCase())))
  )
}

/**
 * Picks a family, then one of its variants, so an item listed 39 times isn't 39 times as likely. With `usable`,
 * a family with a usable variant, and a usable variant, weigh lootTables().usableWeight to everything else's 1.
 */
function pickByFamily<T extends { name: string }>(items: T[], rng: Rng, usable?: (item: T) => boolean): T {
  const families = [...new Set(items.map(i => itemFamily(i.name)))]
  const variants = (family: string) => items.filter(i => itemFamily(i.name) === family)
  if (!usable) return uniformPick(variants(uniformPick(families, rng)), rng)
  const weight = lootTables().usableWeight
  const family = weightedPick(families, f => (variants(f).some(usable) ? weight : 1), rng)
  return weightedPick(variants(family), i => (usable(i) ? weight : 1), rng)
}

/**
 * Rolls a random magic item appropriate for `partyLevel`, weighted by rarity. Draws from the
 * 2024 SRD's magic-items cache (srd2024.ts, plus COMMON_2024_EXTRAS) by default -- pass `ruleset: "2014"`
 * for the 2014 cache (srd.ts) -- blended with the player's homebrew: when both have an item of the rolled rarity,
 * HOMEBREW_SHARE of picks come from homebrew. Within a side, items are picked family first, leaning toward
 * what some member of `party` can use (see pickByFamily; an empty party weighs nothing). Returns
 * the ruleset actually used alongside the name/rarity, since a caller that didn't pass one still
 * needs to know which cache produced the result (e.g. to pass the matching ruleset to srd_lookup
 * afterward), and `homebrew: true` for a homebrew item. Returns just a name and rarity, no
 * mechanical bonuses -- consistent with create_character_from_srd's unslotted-starting-gear
 * convention (see ROADMAP.md's "Inventory v1 boundaries" note). Throws if partyLevel is out of the
 * valid 1-20 range, or if no items exist for the rolled rarity.
 */
export function generateMagicItemLoot(
  partyLevel: number,
  ruleset: MagicItemRuleset = "2024",
  rng: Rng = Math.random,
  party: Character[] = [],
): LootItem & { rarity: Rarity } {
  if (partyLevel < 1 || partyLevel > 20) {
    throw new Error(`partyLevel must be between 1 and 20, got ${partyLevel}.`)
  }
  const { weights } = lootTables().rarityWeightsByTier.find(t => partyLevel <= t.maxLevel)!
  const rarity = weightedPick(Object.keys(weights) as Rarity[], r => weights[r]!, rng)
  const pool = ruleset === "2024" ? [...listMagicItems2024(), ...COMMON_2024_EXTRAS] : listMagicItems()
  const itemsOfRarity = pool.filter(i => i.rarity === rarity)
  if (itemsOfRarity.length === 0) {
    throw new Error(`No cached magic items found with rarity "${rarity}".`)
  }
  const homebrew = itemsOfRarity.filter(i => i.homebrew)
  const srd = itemsOfRarity.filter(i => !i.homebrew)
  const side = homebrew.length === 0 ? srd : srd.length === 0 ? homebrew : rng() < HOMEBREW_SHARE ? homebrew : srd
  const profiles = party.map(useProfile)
  const useOf = profiles.length > 0 ? magicItemUseLookup() : undefined
  const usable = useOf && ((i: { name: string; homebrew?: true }) => (ruleset === "2014" && !i.homebrew) || profiles.some(p => canUse(p, useOf(i.name))))
  const item = pickByFamily(side, rng, usable)
  const spellLevel = item.homebrew ? undefined : scrollSpellLevel(item.name, rng)
  return {
    name: item.name,
    rarity,
    ruleset,
    ...(item.homebrew && { homebrew: true as const }),
    ...(spellLevel !== undefined && { spell: uniformPick(spellsOfLevel2024(spellLevel), rng) }),
  }
}

type EquipmentCategory = { category?: { name: string }; equipment_category?: { name: string } }

/** Rolls a uniformly-random piece of mundane equipment, from either ruleset's cached equipment, rerolling mounts and vehicles. */
export function generateEquipmentLoot(
  ruleset: MagicItemRuleset = "2024",
): { name: string; ruleset: MagicItemRuleset } {
  const pool = ruleset === "2024" ? listEquipment2024() : listEquipment()
  const find = ruleset === "2024" ? findEquipment2024 : findEquipment
  const excluded = new Set(lootTables().equipmentExcludedCategories)
  for (let tries = 0; tries < 100; tries++) {
    const { name } = uniformPick(pool)
    const entry = find(name) as EquipmentCategory
    // 2024 SRD entries carry `category`; 2014 and homebrew carry `equipment_category`.
    if (!excluded.has(entry.category?.name ?? entry.equipment_category?.name ?? "")) return { name, ruleset }
  }
  throw new Error(`No ${ruleset} equipment outside the excluded categories (${[...excluded].join(", ")}) turned up in 100 rolls.`)
}

interface RawLootMonster {
  name: string
  type: string
  challenge_rating: number
  armor_class: Array<{ armor?: Array<{ name: string }> }>
  actions?: Array<{ name: string }>
}

export interface CreatureLoot {
  creature: string
  items: LootItem[]
  /** Coins, in gp (characters track gold as one gp number). */
  gp: number
}

/** Creature types that carry money; anything else only drops gear it visibly uses. */
const COIN_CARRIERS = new Set(["humanoid", "giant"])

/**
 * A stat block may name a weapon the 2014 way, "Crossbow, Heavy", where the 2024 list says
 * "Heavy Crossbow": try both orders.
 */
function gearNamed(actionName: string, gear: Map<string, string>): string | undefined {
  const lower = actionName.toLowerCase()
  const parts = lower.split(", ")
  const swapped = parts.length === 2 ? `${parts[1]} ${parts[0]}` : undefined
  return gear.get(lower) ?? (swapped ? gear.get(swapped) : undefined)
}

/** Coins by challenge rating, from lootTables().creatureCoins. */
function coinsForCR(cr: number): number {
  const row = lootTables().creatureCoins.filter(r => r.minCR <= cr).at(-1)!
  return rollNotation(row.dice).total * row.multiplier
}

/**
 * What a defeated creature was carrying: the armor its stat block lists, the 2024 weapons or armor its
 * attacks are named after (and a pack of ammunition for a weapon that fires it), coins by CR (money-carrying types, or anything carrying gear), and a CR-scaled
 * chance of a magic item. Beasts and swarms carry nothing; any other empty body has trinketChance of a worthless trinket. Takes the raw SRD monster (findMonster),
 * since the trimmed stat block doesn't keep armor.
 */
export function lootCreature(raw: unknown, recentTrinkets: string[] = []): CreatureLoot {
  const monster = raw as RawLootMonster
  const weaponsAndArmor = new Map([...listWeapons2024(), ...listArmorNames2024()].map(n => [n.toLowerCase(), n]))
  const gear = new Set<string>()
  for (const ac of monster.armor_class) for (const armor of ac.armor ?? []) gear.add(armor.name)
  for (const action of monster.actions ?? []) {
    const name = gearNamed(action.name, weaponsAndArmor)
    if (!name) continue
    gear.add(name)
    const ammo = ammunitionFor(name)
    if (ammo) gear.add(ammo)
  }
  const items: CreatureLoot["items"] = [...gear].map(name => ({ name, ruleset: "2024" as const }))
  const carriesCoins = COIN_CARRIERS.has(monster.type) || gear.size > 0
  if (!carriesCoins) {
    // Coin carriers always roll some coins, so only these bodies can come back empty.
    const type = monster.type.toLowerCase()
    const { trinketChance, trinkets } = lootTables()
    if (type !== "beast" && !type.startsWith("swarm") && Math.random() < trinketChance) {
      // Trinkets picked lately in any campaign are skipped while others are left.
      const fresh = trinkets.filter(t => !recentTrinkets.includes(t))
      items.push({ name: uniformPick(fresh.length ? fresh : trinkets, Math.random), ruleset: "2024", trinket: true })
    }
    return { creature: monster.name, items, gp: 0 }
  }
  const cr = monster.challenge_rating
  if (Math.random() < Math.min(0.5, 0.05 + 0.03 * cr)) {
    const item = generateMagicItemLoot(Math.min(20, Math.max(1, Math.ceil(cr))), "2024")
    items.push(item)
  }
  return { creature: monster.name, items, gp: Math.round(coinsForCR(cr) * 100) / 100 }
}

/** The trinkets a search turned up, for recentPicks.ts to remember. */
export function trinketPicks(items: { name: string; trinket?: true }[]): RecentPick[] {
  const keep = keepFor(lootTables().trinkets.length)
  return items.filter(i => i.trinket).map(i => ({ table: "trinkets", value: i.name, keep }))
}

/** A hoard's gem and art descriptions, for recentPicks.ts to remember. */
export function valuablePicks(hoard: Pick<Hoard, "valuables">): RecentPick[] {
  const keep = keepFor(Object.values(lootTables().hoard.valuables).flat().length)
  return hoard.valuables.map(v => ({ table: "valuables", value: v.name.replace(/ \(\d+ gp\)$/, ""), keep }))
}

export const HOARD_SIZES = ["pocket", "stash", "hoard", "legendary"] as const
export type HoardSize = (typeof HOARD_SIZES)[number]

export interface Hoard {
  size: HoardSize
  sizeRolled: boolean
  /** Coins, in gp. */
  gp: number
  /** Gems and art objects, named "<description> (<N> gp)" so sell_item pays their full value. */
  valuables: { name: string; gp: number }[]
  items: LootItem[]
}

/**
 * A treasure pile (lair, chest, cache, quest reward) for `partyLevel`: coins by tier and size, gems
 * and art objects of the tier's values, and magic items from generateMagicItemLoot. Size is rolled
 * by lootTables().hoard.sizeWeights when omitted.
 */
export function generateHoard(
  partyLevel: number,
  { size, ruleset = "2024", party = [], recent = [] }: { size?: HoardSize; ruleset?: MagicItemRuleset; party?: Character[]; /** Valuable descriptions picked lately in any campaign. */ recent?: string[] } = {},
  rng: Rng = Math.random,
): Hoard {
  if (partyLevel < 1 || partyLevel > 20) throw new Error(`partyLevel must be between 1 and 20, got ${partyLevel}.`)
  const table = lootTables().hoard
  const chosen = size ?? weightedPick([...HOARD_SIZES], s => table.sizeWeights[s], rng)
  const tier = table.tiers.find(t => partyLevel <= t.maxLevel)!
  const count = (notation: string) => Math.max(0, rollNotation(notation, rng).total)
  const gp = rollNotation(tier.coins[chosen].dice, rng).total * tier.coins[chosen].multiplier
  const used = new Set<string>()
  const valuables = Array.from({ length: count(table.valuableCount[chosen]) }, () => {
    const value = uniformPick(tier.valuableValues, rng)
    const all = table.valuables[value]
    // Unused in this pile and not picked lately, else unused here, else any.
    const pool = [all.filter(d => !used.has(d) && !recent.includes(d)), all.filter(d => !used.has(d)), all].find(p => p.length)!
    const description = uniformPick(pool, rng)
    used.add(description)
    return { name: `${description} (${value} gp)`, gp: value }
  })
  const items = Array.from({ length: count(table.magicItemCount[chosen]) }, () => generateMagicItemLoot(partyLevel, ruleset, rng, party))
  return { size: chosen, sizeRolled: size === undefined, gp, valuables, items }
}
