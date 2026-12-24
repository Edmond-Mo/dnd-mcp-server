/** Read-only lookups against the locally cached D&D 5e SRD data (see scripts/fetchSrd.ts). No MCP/transport imports, no network access. */

import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { readJson, readNamedJson } from "./atomicWrite.js"
import { fuzzyMatch } from "./fuzzyMatch.js"
import { dataDir } from "./paths.js"

const srdDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../srd",
)

/** Player-added stat blocks (see homebrew.ts), saved in the 2014 SRD shape under the same category folder names. Runtime state, so it lives under dataDir, not next to srd/. */
export const homebrewDir = path.join(dataDir, "homebrew")

/** Optional local edition/stat-block overrides (e.g. 2025 Monster Manual updates to 2014 SRD monsters). Takes precedence over cached SRD files when present; empty by default. */
export const overridesDir = path.join(dataDir, "overrides")

type HomebrewEntry = { name: string; homebrew?: boolean; equipment_category?: { name: string } }

function readDynamicDir<T = HomebrewEntry>(baseDir: string, category: string, label: string): T[] {
  const dir = path.join(baseDir, category)
  if (!fs.existsSync(dir)) return []
  const items: T[] = []
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith(".json"))) {
    const full = path.join(dir, file)
    const stat = fs.statSync(full, { throwIfNoEntry: false })
    if (!stat) continue // another session removed it after the listing
    let cached = homebrewFiles.get(full)
    // Saves rename a new file into place (a new inode), so any change, from any session, misses the cache.
    if (!cached || cached.ino !== stat.ino || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
      try {
        cached = { ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size, entry: readNamedJson(full) }
      } catch (err) {
        // One hand-edited or sync-damaged file must not break every lookup and list in the category.
        cached = { ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size }
        console.error(`Skipping ${label} file: ${err instanceof Error ? err.message : String(err)}`)
      }
      homebrewFiles.set(full, cached)
    }
    // A copy, so a caller changing what it got can't change the cache.
    if (cached.entry) items.push(structuredClone(cached.entry) as T)
  }
  return items
}

/** Every homebrew entry in one category folder; none if the folder doesn't exist yet. */
export function readHomebrew<T = HomebrewEntry>(category: string): T[] {
  return readDynamicDir<T>(homebrewDir, category, "homebrew")
}

/** Every local override entry in one category folder (takes precedence over SRD); none if the folder doesn't exist yet. */
export function readOverrides<T = HomebrewEntry>(category: string): T[] {
  return readDynamicDir<T>(overridesDir, category, "override")
}

/** Parsed homebrew files by path: item lookups read a whole folder (hundreds of files) each time, so only changed files are parsed again. */
const homebrewFiles = new Map<string, { ino: number; mtimeMs: number; size: number; entry?: unknown }>()

/** Carries the homebrew mark through a list helper's projection, so srd_list shows which entries are homebrew. */
export const homebrewMark = (entry: { homebrew?: boolean }) => (entry.homebrew ? { homebrew: true as const } : {})

export const isWeapon = (entry: HomebrewEntry) => entry.equipment_category?.name.toLowerCase() === "weapon"

/**
 * Normalizes a display name to the SRD API's own hyphenated index convention,
 * e.g. "Ammunition, +1" -> "ammunition-1". Distinct from characterStore's
 * slugify, which produces underscores and wouldn't match these index keys.
 */
export function srdSlugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/\+/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/** Per category folder: srdSlugify(entry.name) -> file, for the cached files not named after their entry ("Wererat, Rat Form" is wererat-rat.json). */
const nameIndex = new Map<string, Map<string, string>>()

/** The SRD file in `categoryDir` whose file name or entry name slugs to `name`, if any. Shared with homebrew.ts's SRD-name check. */
export function srdFileFor(categoryDir: string, name: string): string | undefined {
  const slug = srdSlugify(name)
  const direct = path.join(categoryDir, `${slug}.json`)
  if (fs.existsSync(direct)) return direct
  if (!fs.existsSync(categoryDir)) return undefined
  let index = nameIndex.get(categoryDir)
  if (!index) {
    index = new Map()
    for (const file of fs.readdirSync(categoryDir).filter(f => f.endsWith(".json"))) {
      const full = path.join(categoryDir, file)
      index.set(srdSlugify(readJson<{ name: string }>(full).name), full)
    }
    nameIndex.set(categoryDir, index)
  }
  return index.get(slug)
}

/**
 * Looks up `<dir>/<category>/<slug>.json` by exact slug (file name or entry name), then an exact homebrew entry from
 * `homebrew` (a homebrew category folder, optionally filtered), then by fuzzy match over both.
 * Shared with srd2024.ts; `notFoundLabel` is the prefix of the "not found" error (e.g. `SRD monster`).
 */
export function findResourceIn(
  dir: string,
  category: string,
  notFoundLabel: string,
  name: string,
  homebrew?: { category: string; keep?: (entry: HomebrewEntry) => boolean },
): unknown {
  const slug = srdSlugify(name)
  const filePath = srdFileFor(path.join(dir, category), name)
  if (filePath) {
    return readJson(filePath)
  }

  const brew = homebrew ? readHomebrew(homebrew.category).filter(homebrew.keep ?? (() => true)) : []
  const brewBySlug = new Map(brew.map(entry => [srdSlugify(entry.name), entry]))
  const exactBrew = brewBySlug.get(slug)
  if (exactBrew) {
    return exactBrew
  }

  const categoryDir = path.join(dir, category)
  const slugs = fs
    .readdirSync(categoryDir)
    .filter(file => file.endsWith(".json"))
    .map(file => file.slice(0, -".json".length))
  const match = fuzzyMatch(slug, [...slugs, ...brewBySlug.keys()])
  if (match) {
    return brewBySlug.get(match) ?? readJson(path.join(categoryDir, `${match}.json`))
  }

  throw new Error(`${notFoundLabel} "${name}" not found`)
}

/** Every entry in `<dir>/<category>/`, parsed. Shared with srd2024.ts's list helpers. */
export function readCategory<T>(dir: string, category: string): T[] {
  const categoryDir = path.join(dir, category)
  return fs
    .readdirSync(categoryDir)
    .filter(file => file.endsWith(".json"))
    .map(file => readJson<T>(path.join(categoryDir, file)))
}

export const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)

/** `withHomebrew` is false only for conditions, which homebrew can't add. */
function findResource(category: string, name: string, withHomebrew = true): unknown {
  return findResourceIn(srdDir, category, `SRD ${category.replace(/s$/, "")}`, name, withHomebrew ? { category } : undefined)
}

/** A 2014 category's cached entries plus that category's homebrew. */
function withHomebrew<T>(category: string): T[] {
  return [...readCategory<T>(srdDir, category), ...readHomebrew<T>(category)]
}

export function findMonster(name: string): unknown {
  const slug = srdSlugify(name)
  const overrides = readOverrides<{ name: string }>("monsters")
  if (overrides.length > 0) {
    const exactOverride = overrides.find(m => srdSlugify(m.name) === slug)
    if (exactOverride) return exactOverride
  }
  const found = findResource("monsters", name) as { name: string }
  if (overrides.length > 0) {
    const foundSlug = srdSlugify(found.name)
    const overrideForFound = overrides.find(m => srdSlugify(m.name) === foundSlug)
    if (overrideForFound) return overrideForFound
  }
  return found
}

/** Throws unless a typo-tolerant lookup landed on the name asked for: a tool that acts on the entry must not act on a near miss ("Mind Sliver" is not "Mind Spike"). */
export function exactName<T extends { name: string }>(found: T, name: string, label: string): T {
  if (srdSlugify(found.name) !== srdSlugify(name)) throw new Error(`${label} "${name}" not found (closest is "${found.name}"). Use the exact name.`)
  return found
}

/** findMonster without its close-guess fallback ("dragon" -> Pseudodragon): a fight, loot or XP needs the exact creature. */
export function findMonsterExact(name: string): unknown {
  return exactName(findMonster(name) as { name: string }, name, "SRD monster")
}

export function findEquipment(name: string): unknown {
  return findResource("equipment", name)
}

export function findMagicItem(name: string): unknown {
  return findResource("magic-items", name)
}

export function findCondition(name: string): unknown {
  return findResource("conditions", name, false)
}

export const CP_PER_UNIT: Record<string, number> = { cp: 1, sp: 10, ep: 50, gp: 100, pp: 1000 }

/**
 * Converts a cached equipment entry's `cost` (e.g. `{ quantity: 15, unit: "gp" }`) to a flat gp
 * amount, using standard 5e currency conversion (1gp = 10sp = 50ep... = 100cp = 0.1pp). Throws if
 * the entry has no `cost` or an unrecognized unit -- callers (e.g. sell_item's price-derivation
 * fallback) should treat that as "can't derive a price," not crash. 2024 equipment isn't
 * supported -- srd2024's cost is embedded in free-text names (e.g. "Calligrapher's Supplies (10
 * GP)"), not a typed field like this one.
 */
export function equipmentCostInGold(equipment: unknown): number {
  const cost = (equipment as { cost?: { quantity: number; unit: string } }).cost
  if (!cost) {
    throw new Error("Equipment entry has no cost field")
  }
  const centicopperPerUnit = CP_PER_UNIT[cost.unit]
  if (centicopperPerUnit === undefined) {
    throw new Error(`Unrecognized currency unit "${cost.unit}"`)
  }
  return (cost.quantity * centicopperPerUnit) / 100
}

/**
 * sell_item's default price: half an SRD equipment entry's cost. Only for that exact item (case,
 * spaces and hyphens aside) -- findEquipment's fuzzy fallback would price "Longsword +1" or
 * "Shield +1" as the plain item, so a near-miss throws instead.
 */
export function resaleValueInGold(itemName: string): number {
  const entry = findEquipment(itemName) as { name: string }
  const key = (name: string) => srdSlugify(name).replace(/-/g, "")
  if (key(entry.name) !== key(itemName)) {
    throw new Error(`SRD equipment "${itemName}" not found (closest is "${entry.name}", a different item)`)
  }
  return equipmentCostInGold(entry) / 2
}

/** Top of each rarity's value band in the 2014 DMG's Selling Treasure table; artifacts and "varies" have no price. */
const RARITY_VALUE_GP: Record<string, number> = { common: 100, uncommon: 500, rare: 5000, "very rare": 50000, legendary: 200000 }

type LootTableFile = { hoard: { valuables: Record<string, string[]> }; trinkets: string[] }
let lootTable: LootTableFile | undefined
/** lore/loot-tables.json, read here (and once), since loot.ts imports this module. */
const lootTableFile = (): LootTableFile => (lootTable ??= readJson<LootTableFile>(path.join(srdDir, "../lore/loot-tables.json")))
/**
 * A gem or art object's value, as generate_hoard names it ("<description> (250 gp)"): only for a description listed at
 * that value in lore/loot-tables.json, so a hand-named "Rock (5000 gp)" is worth nothing.
 */
function valuableValue(itemName: string): number | undefined {
  const match = /^(.*) \((\d+) gp\)$/.exec(itemName)
  if (!match) return undefined
  return lootTableFile().hoard.valuables[match[2]]?.includes(match[1]) ? Number(match[2]) : undefined
}

/**
 * An item's market value in gp: a valuable's trailing "(N gp)", else its SRD equipment cost, else its
 * magic-item rarity's top value (homebrew included), else the same from the 2024 SRD (2024-only names
 * such as "Light Crossbow"); undefined when none is known. Exact names only, as resaleValueInGold.
 */
export function itemValueInGold(itemName: string): number | undefined {
  const valuable = valuableValue(itemName)
  if (valuable !== undefined) return valuable
  // A keepsake from loot_creature is worth a copper or two, not an unpriced item's hand-set sale price.
  if (lootTableFile().trinkets.includes(itemName)) return TRINKET_VALUE_GP
  // Loot puts a scroll on a sheet as "Spell Scroll: Sleep": worth what its scroll is. The bare 2024 "Spell Scroll" it
  // hands out is only ever a cantrip or level 1 one, a Common item.
  const scroll = /^(Spell Scroll.*?): .+$/.exec(itemName)?.[1]
  if (scroll) return scroll === "Spell Scroll" ? RARITY_VALUE_GP.common : itemValueInGold(scroll)
  try {
    return resaleValueInGold(itemName) * 2
  } catch {
    // not mundane SRD gear: try the magic items
  }
  try {
    const item = findMagicItem(itemName) as { name: string; rarity?: { name: string } }
    if (srdSlugify(item.name) === srdSlugify(itemName)) return RARITY_VALUE_GP[item.rarity?.name.toLowerCase() ?? ""]
  } catch {
    // not a 2014 magic item either: try the 2024 SRD
  }
  return itemValue2024(itemName)
}

/** Read straight from srd2024/, since srd2024.ts imports this module. */
function itemValue2024(itemName: string): number | undefined {
  const srd2024Dir = path.join(srdDir, "../srd2024")
  const gear = srdFileFor(path.join(srd2024Dir, "equipment"), itemName)
  const cost = gear ? Number(readJson<{ cost?: string }>(gear).cost) : 0
  if (cost > 0) return cost
  const magic = srdFileFor(path.join(srd2024Dir, "magic-items"), itemName)
  return magic ? RARITY_VALUE_GP[readJson<{ rarity?: { name: string } }>(magic).rarity?.name.toLowerCase() ?? ""] : undefined
}

const TRINKET_VALUE_GP = 0.1

/** Ceiling on a hand-set sale price for an item with no catalog value. */
export const UNPRICED_SALE_LIMIT_GP = 500

/**
 * What a character gets for selling an item: half its market value (5e convention), or all of it for
 * a gem or art object ("(N gp)" name). A requested price may be lower (a bad deal) but never higher;
 * with no known value it's required and capped.
 */
export function salePrice(itemName: string, requested?: number): number {
  const value = itemValueInGold(itemName)
  if (value === undefined) {
    if (requested === undefined) throw new Error(`No catalog price for "${itemName}" -- pass "price" (at most ${UNPRICED_SALE_LIMIT_GP} gp).`)
    if (requested > UNPRICED_SALE_LIMIT_GP) throw new Error(`"${itemName}" has no catalog price, so a sale is capped at ${UNPRICED_SALE_LIMIT_GP} gp; got ${requested}.`)
    return requested
  }
  const fair = valuableValue(itemName) !== undefined ? value : value / 2
  if (requested !== undefined && requested > fair) {
    throw new Error(`"${itemName}" sells for at most ${fair} gp (${fair === value ? "its full" : "half its"} ${value} gp value); got ${requested}.`)
  }
  return requested ?? fair
}

/** XP of a CR 30 creature: no defeated combatant is worth more. */
export const MAX_COMBATANT_XP = 155_000

/** Vendor prices: never free, and from the item's sale price (so nothing sells back for more) to triple the catalog value. */
export function validateShopStock(stock: Array<{ itemName: string; price: number }>): void {
  for (const { itemName, price } of stock) {
    if (!(price > 0)) throw new Error(`"${itemName}" needs a price above 0 gp, got ${price}.`)
    const value = itemValueInGold(itemName)
    if (value === undefined) continue
    const floor = salePrice(itemName)
    if (price < floor || price > value * 3) {
      throw new Error(`"${itemName}" is worth ${value} gp, so a shop price must be from ${floor} to ${value * 3} gp; got ${price}.`)
    }
  }
}

/** 15 entries -- small enough to enumerate, unlike monsters/equipment/magic-items. */
export function listConditions(): string[] {
  return readCategory<{ name: string }>(srdDir, "conditions").map(d => d.name).sort()
}

/**
 * 362 entries -- unlike listConditions, too many to eagerly cache, but loot.ts needs the full
 * set (with rarity) to weighted-pick from. Computed at call time; not a hot path.
 */
export type RarityEntry = { name: string; rarity: { name: string }; homebrew?: boolean }
/** Name and rarity of each entry, homebrew marked. */
export const nameAndRarity = (entries: RarityEntry[]) => entries.map(d => ({ name: d.name, rarity: d.rarity.name, ...homebrewMark(d) }))

let srdMagicItems: { name: string; rarity: string }[] | undefined
export function listMagicItems(): { name: string; rarity: string; homebrew?: true }[] {
  // The SRD files never change at runtime, so they're read once; homebrew is re-read (readHomebrew caches by file).
  srdMagicItems ??= nameAndRarity(readCategory<RarityEntry>(srdDir, "magic-items"))
  return [...srdMagicItems, ...nameAndRarity(readHomebrew<RarityEntry>("magic-items"))].sort(byName)
}

/** 237 entries -- same call-time-computed approach as listMagicItems, for loot.ts's mundane-gear roll. */
export function listEquipment(): { name: string; homebrew?: true }[] {
  return withHomebrew<{ name: string; homebrew?: boolean }>("equipment").map(d => ({ name: d.name, ...homebrewMark(d) })).sort(byName)
}

/** Every cached monster's name and challenge rating (with local overrides applied and homebrew included), for srd_list. */
export function listMonsters(): { name: string; cr: number; homebrew?: true }[] {
  const overrides = new Map(
    readOverrides<{ name: string; challenge_rating: number; homebrew?: boolean }>("monsters").map(m => [srdSlugify(m.name), m]),
  )
  const base = readCategory<{ name: string; challenge_rating: number; homebrew?: boolean }>(srdDir, "monsters").map(
    m => overrides.get(srdSlugify(m.name)) ?? m,
  )
  return [...base, ...readHomebrew<{ name: string; challenge_rating: number; homebrew?: boolean }>("monsters")]
    .map(d => ({ name: d.name, cr: d.challenge_rating, ...homebrewMark(d) }))
    .sort(byName)
}

/** Every cached monster's name, type and XP (with local overrides applied and homebrew included), for roll_encounter's pool. */
export function listMonsterXP(): { name: string; type: string; xp: number }[] {
  // The cached SRD never changes while the server runs, so it is read once (every encounter check rolls from it); overrides/homebrew are read each time.
  srdMonsterXP ??= readCategory<MonsterXP>(srdDir, "monsters").map(monsterXP)
  const overrides = new Map(readOverrides<MonsterXP>("monsters").map(m => [srdSlugify(m.name), monsterXP(m)]))
  const base = srdMonsterXP.map(m => ({ ...(overrides.get(srdSlugify(m.name)) ?? m) }))
  return [...base, ...readHomebrew<MonsterXP>("monsters").map(monsterXP)]
}
type MonsterXP = { name: string; type: string; xp: number }
const monsterXP = ({ name, type, xp }: MonsterXP): MonsterXP => ({ name, type, xp })
let srdMonsterXP: MonsterXP[] | undefined

interface RawMonsterAction {
  name: string
  desc: string
  attack_bonus?: number
  dc?: { dc_type: { name: string }; dc_value: number; success_type: string }
  // A versatile weapon's damage is a choose entry: {choose, from: {options: [one-handed, two-handed]}}
  damage?: Array<{ damage_dice?: string; damage_type?: { name: string }; from?: { options: Array<{ damage_dice?: string; damage_type?: { name: string } }> } }>
  usage?: { type: string; dice?: string; min_value?: number; times?: number }
}

interface RawMonster {
  name: string
  size: string
  type: string
  alignment: string
  armor_class: Array<{ value: number }>
  hit_points: number
  hit_dice: string
  speed: Record<string, string>
  strength: number
  dexterity: number
  constitution: number
  intelligence: number
  wisdom: number
  charisma: number
  challenge_rating: number
  xp: number
  damage_vulnerabilities: string[]
  damage_resistances: string[]
  damage_immunities: string[]
  condition_immunities: Array<{ name: string }>
  proficiencies?: Array<{ value: number; proficiency: { index: string } }>
  senses: Record<string, string | number>
  languages: string
  special_abilities?: Array<{ name: string }>
  actions?: RawMonsterAction[]
  legendary_actions?: Array<{ name: string }>
  reactions?: Array<{ name: string }>
}

export interface MonsterAction {
  name: string
  desc: string
  toHit?: number
  /** One entry per damage component, e.g. ["2d10+8 piercing", "2d6 fire"]. */
  damage: string[]
  dc?: { ability: string; value: number; onSave: string }
  usage?: string
}

export interface MonsterStatBlock {
  name: string
  type: string
  ac: number
  hp: number
  hitDice: string
  speed: string
  abilities: Record<"str" | "dex" | "con" | "int" | "wis" | "cha", number>
  /** Saving throw bonuses the block lists (proficient saves); other saves use the ability modifier. */
  saves: Partial<Record<"str" | "dex" | "con" | "int" | "wis" | "cha", number>>
  cr: number
  xp: number
  vulnerabilities: string[]
  resistances: string[]
  immunities: string[]
  conditionImmunities: string[]
  senses: string
  languages: string
  actions: MonsterAction[]
  specialAbilities: string[]
  legendaryActions: string[]
  reactions: string[]
}

/**
 * What a successful save does. The cached data marks some save-for-half actions (e.g. dragon
 * breath) as success_type "none" while their text says "half as much damage", so the text wins.
 */
function saveOutcome(action: RawMonsterAction): string {
  const type = action.dc?.success_type ?? "none"
  return type === "none" && /half as much damage/i.test(action.desc) ? "half" : type
}

/**
 * The parts of a cached 2014 monster a DM runs a fight from -- AC, HP, speed, ability scores, and
 * attacks with to-hit/damage/save DC -- without the API's urls, indexes and proficiency arrays
 * (about a third the size). Special/legendary/reaction abilities are listed by name; pass
 * detail "full" to srd_lookup for their text.
 */
export function monsterStatBlock(raw: unknown): MonsterStatBlock {
  const m = raw as RawMonster
  const usageText = (u: RawMonsterAction["usage"]) =>
    !u ? undefined : u.type === "recharge on roll" ? `recharge ${u.min_value}-6` : u.times ? `${u.times}/${u.type.replace("per ", "")}` : u.type
  return {
    name: m.name,
    type: `${m.size} ${m.type}, ${m.alignment}`,
    ac: m.armor_class[0]?.value ?? 10,
    hp: m.hit_points,
    hitDice: m.hit_dice,
    speed: Object.entries(m.speed).map(([mode, value]) => `${mode} ${value}`).join(", "),
    abilities: { str: m.strength, dex: m.dexterity, con: m.constitution, int: m.intelligence, wis: m.wisdom, cha: m.charisma },
    saves: Object.fromEntries(
      (m.proficiencies ?? [])
        .filter(p => p.proficiency.index.startsWith("saving-throw-"))
        .map(p => [p.proficiency.index.slice("saving-throw-".length), p.value]),
    ),
    cr: m.challenge_rating,
    xp: m.xp,
    vulnerabilities: m.damage_vulnerabilities,
    resistances: m.damage_resistances,
    immunities: m.damage_immunities,
    conditionImmunities: m.condition_immunities.map(c => c.name),
    senses: Object.entries(m.senses).map(([sense, value]) => `${sense.replace(/_/g, " ")} ${value}`).join(", "),
    languages: m.languages,
    actions: (m.actions ?? []).map(a => ({
      name: a.name,
      desc: a.desc,
      ...(a.attack_bonus !== undefined ? { toHit: a.attack_bonus } : {}),
      damage: (a.damage ?? []).map(d => d.from?.options[0] ?? d).filter(d => d.damage_dice).map(d => `${d.damage_dice}${d.damage_type ? ` ${d.damage_type.name.toLowerCase()}` : ""}`),
      ...(a.dc ? { dc: { ability: a.dc.dc_type.name.toLowerCase(), value: a.dc.dc_value, onSave: saveOutcome(a) } } : {}),
      ...(a.usage ? { usage: usageText(a.usage) } : {}),
    })),
    specialAbilities: (m.special_abilities ?? []).map(s => s.name),
    legendaryActions: (m.legendary_actions ?? []).map(l => l.name),
    reactions: (m.reactions ?? []).map(r => r.name),
  }
}
