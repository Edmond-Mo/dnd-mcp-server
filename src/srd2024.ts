/**
 * Read-only lookups against the locally cached 2024 D&D 5e SRD data (see scripts/fetchSrd.ts),
 * sourced from Open5e's v2 API rather than dnd5eapi.co -- distinct from srd.ts's 2014-ruleset
 * cache both in source and in shape (this data leans on free-text fields -- markdown tables,
 * "N + Dex modifier" strings -- rather than typed numeric ones), so it gets its own module
 * rather than being folded into srd.ts. No MCP/transport imports, no network access.
 */

import path from "path"
import { fileURLToPath } from "url"
import { z } from "zod"
import type { Ability } from "./character.js"
import { readJson } from "./atomicWrite.js"
import { fuzzyMatch } from "./fuzzyMatch.js"
import { byName, findResourceIn, homebrewMark, isWeapon, nameAndRarity, readCategory, readHomebrew, srdFileFor, srdSlugify, type RarityEntry } from "./srd.js"

const srd2024Dir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../srd2024",
)

/** `homebrew` names the 2014-shaped homebrew folder that also answers this 2024 category (see homebrew.ts). */
function findResource(category: string, label: string, name: string, homebrew?: Parameters<typeof findResourceIn>[4]): unknown {
  return findResourceIn(srd2024Dir, category, `SRD 2024 ${label}`, name, homebrew)
}

export function listResourceNames(category: string): string[] {
  return readCategory<{ name: string }>(srd2024Dir, category).map(d => d.name).sort()
}

export function findClass2024(name: string): unknown {
  return findResource("classes", "class", name)
}

export function findSpecies2024(name: string): unknown {
  return findResource("species", "species", name, { category: "species" })
}

export function findFeat2024(name: string): unknown {
  return findResource("feats", "feat", name, { category: "feats" })
}

export function findBackground2024(name: string): unknown {
  return findResource("backgrounds", "background", name, { category: "backgrounds" })
}

type HomebrewArmor = { name: string; armor_category?: string; armor_class?: { base: number; dex_bonus: boolean; max_bonus?: number } }

/**
 * Homebrew equipment and magic items with a root-level armor_class, in the 2024 armor shape
 * (ac_display) so AC is computed from them like SRD armor. Shields are left out of this armor
 * list; wornArmor serves them.
 */
function homebrewArmor(): Array<HomebrewArmor & { ac_display: string; homebrew: true }> {
  return [...readHomebrew<HomebrewArmor>("equipment"), ...readHomebrew<HomebrewArmor>("magic-items")]
    .filter(e => e.armor_class && e.armor_category?.toLowerCase() !== "shield")
    .map(e => {
      const { base, dex_bonus, max_bonus } = e.armor_class!
      const dex = dex_bonus ? (max_bonus !== undefined ? ` + Dex modifier (max ${max_bonus})` : " + Dex modifier") : ""
      return { ...e, ac_display: `${base}${dex}`, homebrew: true as const }
    })
}

export function findArmor2024(name: string): unknown {
  return homebrewArmor().find(a => srdSlugify(a.name) === srdSlugify(name)) ?? findResource("armor", "armor", name)
}

/** SRD armor names plus homebrew armor (see homebrewArmor). */
export function listArmorNames2024(): string[] {
  return [...listResourceNames("armor"), ...homebrewArmor().map(a => a.name)].sort()
}

export const DAMAGE_TYPES = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"] as const

export interface ItemMechanics {
  slot?: "armor" | "shield" | "weapon" | "accessory"
  acBonus?: number
  attackBonus?: number
  damageBonus?: number
  savingThrowBonus?: number
  abilityCheckBonus?: number
  /** "Your Strength score is 19 while you wear these": sets the score, never lowers it. */
  abilityScores?: Partial<Record<"str" | "dex" | "con" | "int" | "wis" | "cha", number>>
  /** Lowercase damage types, e.g. ["fire"]. */
  resistances?: string[]
  /** Charges; always recharge fully on a long rest (user's decision, even when the text says "1d6+1 at dawn"). */
  charges?: { max: number }
  requires_attunement?: boolean
}

const itemBonus = z.number().int().min(-5).max(5).optional()
const abilityScore = z.number().int().min(1).max(30).optional()
/** Checks homebrew `mechanics` and magic-item-mechanics.json. Strict, so a misspelled key is refused rather than silently ignored. */
export const itemMechanicsSchema: z.ZodType<ItemMechanics> = z
  .object({
    slot: z.enum(["armor", "shield", "weapon", "accessory"]).optional(),
    acBonus: itemBonus,
    attackBonus: itemBonus,
    damageBonus: itemBonus,
    savingThrowBonus: itemBonus,
    abilityCheckBonus: itemBonus,
    abilityScores: z.object({ str: abilityScore, dex: abilityScore, con: abilityScore, int: abilityScore, wis: abilityScore, cha: abilityScore }).strict().optional(),
    resistances: z.array(z.enum(DAMAGE_TYPES)).optional(),
    charges: z.object({ max: z.number().int().min(1).max(100) }).strict().optional(),
    requires_attunement: z.boolean().optional(),
  })
  .strict()
  .describe("What the item does mechanically while worn/carried, e.g. { slot: \"accessory\", savingThrowBonus: 1, requires_attunement: true }")

type MechanicsEntry = { name: string; mechanics?: ItemMechanics; base_weapon?: string; base_armor?: string; armor_class?: unknown; armor_category?: string; equipment_category?: { name: string } }
const homebrewItems = () => [...readHomebrew<MechanicsEntry>("equipment"), ...readHomebrew<MechanicsEntry>("magic-items")]
/** A 2024 SRD magic item; `armor` is set for magic armor ("Leather Armor (+1)", "Shield (+2)"). */
type MagicItem2024 = {
  name: string
  requires_attunement?: boolean
  attunement_detail?: string | null
  armor?: { name: string; ac_display: string; category?: string } | null
  weapon?: { name: string; is_simple?: boolean } | null
}
const magicItem2024 = (name: string) => readExact<MagicItem2024>(path.join(srd2024Dir, "magic-items"), name)

let mechanicsTable: Map<string, ItemMechanics> | undefined
/** magic-item-mechanics.json (repo root), by slug; read once. */
function tableMechanics(name: string): ItemMechanics | undefined {
  mechanicsTable ??= new Map(
    Object.entries(readJson<Record<string, ItemMechanics>>(path.join(srd2024Dir, "../magic-item-mechanics.json"))).map(([k, v]) => [srdSlugify(k), v]),
  )
  return mechanicsTable.get(srdSlugify(name))
}

/** Built-in values with the table's laid over them field by field; undefined when neither knows anything. */
export function mergeMechanics(builtIn: ItemMechanics | undefined, table: ItemMechanics | undefined): ItemMechanics | undefined {
  return builtIn || table ? { ...builtIn, ...table } : undefined
}

/**
 * What an item does mechanically, by exact name (never fuzzy): a homebrew entry's own `mechanics` as is;
 * otherwise a 2024 SRD magic item's requires_attunement and, for magic armor, its slot and the +N in its
 * name, with magic-item-mechanics.json overriding field by field.
 */
export function itemMechanics(name: string): ItemMechanics | undefined {
  const homebrew = bySlug(homebrewItems(), name)
  if (homebrew?.mechanics) return homebrew.mechanics
  const magic = magicItem2024(name)
  const builtIn: ItemMechanics | undefined = magic && {
    ...(typeof magic.requires_attunement === "boolean" && { requires_attunement: magic.requires_attunement }),
    ...(magic.armor && { slot: magic.armor.name === "Shield" ? "shield" : "armor" }),
    ...(magic.armor && nameBonus(magic.name) && { acBonus: nameBonus(magic.name) }),
  }
  return mergeMechanics(builtIn, tableMechanics(name))
}

export type WornArmor = { name: string; ac_display: string; shield: boolean }
const isShieldName = (name: string) => name === "Shield"

/** Armor with an AC of its own, by exact name: homebrew with armor_class, SRD 2024 armor, or 2024 SRD magic armor (its base's AC; the +N is itemMechanics' acBonus). */
function ownArmor(name: string): WornArmor | undefined {
  const homebrew = bySlug(homebrewArmor(), name)
  if (homebrew) return { name: homebrew.name, ac_display: homebrew.ac_display, shield: false }
  const shield = bySlug(homebrewItems(), name)
  if (shield?.armor_class && shield.armor_category?.toLowerCase() === "shield") {
    return { name: shield.name, ac_display: String((shield.armor_class as { base: number }).base), shield: true }
  }
  const armor = readExact<{ name: string; ac_display: string }>(path.join(srd2024Dir, "armor"), name) ?? magicItem2024(name)?.armor ?? undefined
  return armor && { name: armor.name, ac_display: armor.ac_display, shield: isShieldName(armor.name) }
}

/** A base armor for an "any armor" magic item: must have an AC of its own (so bases never chain) and not be a shield. Shared with homebrew.ts's base_armor check. */
export function baseArmor(name: string): WornArmor {
  const base = ownArmor(name)
  if (!base || base.shield) throw new Error(`Base armor "${name}" not found, or has no AC of its own. Use an exact body armor name, e.g. "Plate Armor".`)
  return base
}

/**
 * What AC is computed from for a worn armor/shield, by exact name; undefined when unknown (AC then stays
 * hand-set). `name` is the armor the AC comes from ("Leather Armor" for "Leather Armor (+1)"), and
 * ac_display never includes a magic +N (that is itemMechanics' acBonus). baseArmor is the inventory
 * copy's own pick for an "any medium or heavy armor" item (homebrew armor or an SRD magic item).
 */
export function wornArmor(name: string, baseArmorName?: string): WornArmor | undefined {
  const own = ownArmor(name)
  if (own) return own
  const homebrew = bySlug(homebrewItems(), name)
  if (homebrew?.base_armor) return ownArmor(homebrew.base_armor)
  // Only an armor item takes a per-copy base ("Ring of Protection" + "Plate Armor" is no armor).
  const entry = magicEntry(name) as { equipment_category?: { name: string }; category?: { name: string } } | undefined
  if (!baseArmorName || (entry?.equipment_category ?? entry?.category)?.name !== "Armor") return undefined
  const picked = ownArmor(baseArmorName)
  return picked && !picked.shield ? picked : undefined
}

/** Homebrew weapons, mundane or magic (a weapon with a rarity is saved in magic-items). */
const homebrewWeapons = () => [...readHomebrew("equipment"), ...readHomebrew("magic-items")].filter(isWeapon)

export function findWeapon2024(name: string): unknown {
  return homebrewWeapons().find(w => srdSlugify(w.name) === srdSlugify(name)) ?? findResource("weapons", "weapon", name, { category: "equipment", keep: isWeapon })
}

type DamagePart = { damage_dice: string; damage_type: { name: string } }
/** An extra part rolled on a hit; no damage_type means the base weapon's type, `vs` limits it to one creature type. */
type ExtraPart = { damage_dice: string; damage_type?: { name: string }; vs?: string }
type WeaponEntry = {
  name: string
  damage_dice?: string
  damage_type?: { name: string }
  damage?: DamagePart
  extra_damage?: ExtraPart[]
  properties?: Array<{ name?: string; property?: { name: string; type?: string | null }; detail?: string }>
  /** A homebrew weapon's 2024 Weapon Mastery. */
  mastery?: { name: string }
  weapon_range?: string
  range?: number | { normal: number; long?: number }
  long_range?: number
  bonus?: number
  base_weapon?: string
  /** SRD 2024 weapons say is_simple; homebrew (2014 shape) says weapon_category "Simple"/"Martial". */
  is_simple?: boolean
  weapon_category?: string
  /** A 2024 SRD magic weapon's base weapon, in full. */
  weapon?: WeaponEntry | null
}

export interface WeaponProfile {
  name: string
  /** damage[0] is the weapon's own dice; the rest are extra parts rolled on a hit. `vs` (lowercase creature type, e.g. "dragon") limits an extra to targets of that type. */
  damage: Array<{ dice: string; type: string; vs?: string }>
  finesse: boolean
  ranged: boolean
  /** Normal range in feet for ranged or thrown weapons (undefined for non-thrown melee). */
  range?: number
  /** Long range in feet for ranged or thrown weapons (disadvantage beyond normal range). */
  longRange?: number
  /** Melee reach in feet (10 for Reach weapons, 5 otherwise). */
  reachFt?: number
  /** True when the weapon has the Thrown property (melee weapon usable at range). */
  thrown?: boolean
  /** The catalog's +N to attack and damage rolls (0 when none). */
  bonus: number
  /** The 2024 Weapon Mastery property, and the base weapon a character must have mastered to use it. */
  mastery?: { name: string; weapon: string }
}

const ownDice = (e: WeaponEntry): DamagePart | undefined =>
  e.damage ?? (e.damage_dice && e.damage_type ? { damage_dice: e.damage_dice, damage_type: e.damage_type } : undefined)
const readExact = <T = WeaponEntry>(dir: string, name: string) => {
  const file = srdFileFor(dir, name)
  return file ? readJson<T>(file) : undefined
}
const bySlug = <T extends { name: string }>(entries: T[], name: string) => entries.find(e => srdSlugify(e.name) === srdSlugify(name))
/** "Battleaxe (+1)" and the 2014 "Weapon, +1" carry their bonus only in the name; "Weapon, +1, +2, or +3" names several, so none (the copy's own bonus decides). */
function nameBonus(name: string): number {
  const bonuses = name.match(/\+\d+/g) ?? []
  return bonuses.length === 1 ? Number(bonuses[0].slice(1)) : 0
}

/** A homebrew or SRD 2024 weapon, by exact name. */
function exactWeapon(name: string): WeaponEntry | undefined {
  return bySlug(homebrewWeapons() as WeaponEntry[], name) ?? readExact(path.join(srd2024Dir, "weapons"), name)
}

const AMMO_PACKS = new Map([["arrow", "Arrows (20)"], ["bolt", "Bolts (20)"], ["bullet", "Bullets, Sling (20)"], ["needle", "Needles (50)"]])

/** The 2024 equipment pack a weapon fires, from its Ammunition detail ("Range 150/600; Arrow" -> "Arrows (20)"), if any. */
export function ammunitionFor(weaponName: string): string | undefined {
  const properties = exactWeapon(weaponName)?.properties
  const ammo = properties?.find(p => p.property?.name === "Ammunition")?.detail?.split(";")[1]?.trim().toLowerCase() ?? ""
  // The Pistol and Musket fire Bullets too; a Loading bullet weapon is a firearm, the Sling isn't.
  if (ammo === "bullet" && properties!.some(p => p.property?.name === "Loading")) return "Bullets, Firearm (10)"
  return AMMO_PACKS.get(ammo)
}

/** A 2024 SRD magic item built on a base weapon ("Flame Tongue Longsword", "Battleaxe (+1)"), by exact name. */
function magicWeapon2024(name: string): WeaponEntry | undefined {
  const entry = readExact(path.join(srd2024Dir, "magic-items"), name)
  return entry?.weapon ? entry : undefined
}

/** The magic half of a magic weapon whose base is chosen separately: homebrew first, then 2014 and 2024 SRD magic items. */
function magicEntry(name: string): WeaponEntry | undefined {
  return (
    bySlug([...readHomebrew<WeaponEntry>("equipment"), ...readHomebrew<WeaponEntry>("magic-items")], name) ??
    readExact(path.join(srd2024Dir, "../srd/magic-items"), name) ??
    readExact(path.join(srd2024Dir, "magic-items"), name)
  )
}

export type ArmorKind = "light" | "medium" | "heavy" | "shield"
/** What limits who can use a magic item: a base weapon's proficiency, an armor's training, or the classes it attunes to. */
export interface MagicItemUse {
  weapon?: { name: string; martial: boolean }
  armor?: ArmorKind
  classes?: string[]
}

const SPELLCASTERS = ["Bard", "Cleric", "Druid", "Paladin", "Ranger", "Sorcerer", "Warlock", "Wizard"]

/** A worn armor's category by exact name (homebrew armor_category, else SRD 2024 armor); the SRD files Shield under "heavy". */
function armorKind(name: string): ArmorKind | undefined {
  if (isShieldName(name)) return "shield"
  const category = bySlug(homebrewItems(), name)?.armor_category ?? readExact<{ category?: string }>(path.join(srd2024Dir, "armor"), name)?.category
  return category?.toLowerCase() as ArmorKind | undefined
}

/** "Requires Attunement by a Sorcerer, Warlock, or Wizard" -> those classes; "by a Spellcaster" -> every caster; anything else (a Dwarf) none. */
function attunementClasses(detail: string | null | undefined): string[] | undefined {
  const by = detail?.match(/by an? (.*)$/)?.[1]
  if (!by) return undefined
  if (/spellcaster/i.test(by)) return SPELLCASTERS
  const classes = listResourceNames("classes")
  const named = by.split(/,\s*(?:or\s+)?|\s+or\s+/).map(s => s.replace(/^an?\s+/, "").trim()).filter(c => classes.includes(c))
  return named.length > 0 ? named : undefined
}

/**
 * What limits who can use a magic item, by exact name, or undefined for none: a homebrew item's base_weapon (its
 * martial-ness) or base_armor/own armor_category; a 2024 SRD magic item's weapon, armor and attunement classes.
 * 2014 SRD items have no base, so no limit (the caller keeps a 2014 pick from reading a 2024 namesake).
 */
export function magicItemUse(name: string): MagicItemUse | undefined {
  return magicItemUseLookup()(name)
}

const srdItemUse = new Map<string, MagicItemUse | undefined>()
/**
 * magicItemUse for many names (a loot pick checks every candidate): homebrew is read once per lookup, and
 * SRD answers are kept, since those files never change at runtime.
 */
export function magicItemUseLookup(): (name: string) => MagicItemUse | undefined {
  const homebrewBySlug = new Map(homebrewItems().map(e => [srdSlugify(e.name), e]))
  return name => {
    const homebrew = homebrewBySlug.get(srdSlugify(name))
    if (homebrew) return homebrewItemUse(homebrew)
    if (!srdItemUse.has(name)) srdItemUse.set(name, srdMagicItemUse(name))
    return srdItemUse.get(name)
  }
}

function homebrewItemUse(homebrew: MechanicsEntry): MagicItemUse | undefined {
  const weapon = homebrew.base_weapon ? exactWeapon(homebrew.base_weapon) : undefined
  if (weapon) return { weapon: { name: weapon.name, martial: weapon.is_simple === undefined ? /martial/i.test(weapon.weapon_category ?? "") : !weapon.is_simple } }
  const armor = armorKind(homebrew.base_armor ?? homebrew.name)
  return armor && { armor }
}

function srdMagicItemUse(name: string): MagicItemUse | undefined {
  const magic = magicItem2024(name)
  if (!magic) return undefined
  const use: MagicItemUse = {
    ...(magic.weapon && { weapon: { name: magic.weapon.name, martial: magic.weapon.is_simple === false } }),
    ...(magic.armor && { armor: magic.armor.name === "Shield" ? "shield" : (magic.armor.category?.toLowerCase() as ArmorKind) }),
    ...(attunementClasses(magic.attunement_detail) && { classes: attunementClasses(magic.attunement_detail) }),
  }
  return Object.keys(use).length > 0 ? use : undefined
}

const extras = (parts: ExtraPart[] | undefined, baseType: string) =>
  (parts ?? []).map(d => ({ dice: d.damage_dice, type: d.damage_type?.name.toLowerCase() ?? baseType, ...(d.vs && { vs: d.vs.toLowerCase() }) }))

function profile(name: string, weapon: WeaponEntry, bonus: number, extra?: ExtraPart[]): WeaponProfile {
  const base = ownDice(weapon)!
  const type = base.damage_type.name.toLowerCase()
  const properties = (weapon.properties ?? []).map(p => (p.property?.name ?? p.name ?? "").toLowerCase())
  const normalRange = typeof weapon.range === "number" ? (weapon.range > 0 ? weapon.range : undefined) : weapon.range?.normal
  const longRange =
    typeof weapon.long_range === "number"
      ? (weapon.long_range > 0 ? weapon.long_range : undefined)
      : typeof weapon.range === "object"
        ? weapon.range?.long
        : undefined
  const ranged = properties.includes("ammunition") || weapon.weapon_range === "Ranged"
  const thrown = properties.includes("thrown")
  const reachFt = !ranged && properties.includes("reach") ? 10 : undefined
  return {
    name,
    damage: [{ dice: base.damage_dice, type }, ...extras(extra, type)],
    finesse: properties.includes("finesse"),
    ranged,
    ...(normalRange ? { range: normalRange } : {}),
    ...(longRange ? { longRange } : {}),
    ...(reachFt ? { reachFt } : {}),
    ...(thrown ? { thrown: true } : {}),
    bonus,
    ...(masteryOf(weapon) ? { mastery: { name: masteryOf(weapon)!, weapon: weapon.name } } : {}),
  }
}

/** A weapon whose own entry carries dice: an SRD 2024 or homebrew weapon, or a 2024 SRD magic weapon. */
const masteryOf = (weapon: WeaponEntry) => weapon.mastery?.name ?? weapon.properties?.find(p => p.property?.type === "Mastery")?.property?.name

/** What each 2024 Weapon Mastery does, for the attack reply (Graze is applied by weaponAttack itself). */
export const MASTERY_EFFECTS: Record<string, string> = {
  Cleave: "on a melee hit, once per turn you may make one more attack with it against a second creature within 5 ft of the first and within your reach (no ability modifier to its damage unless negative)",
  Graze: "on a miss, the target still takes damage equal to the attack's ability modifier",
  Nick: "the Light property's extra attack can be made as part of the Attack action instead of a Bonus Action, once per turn",
  Push: "on a hit, you may push a Large or smaller target up to 10 ft straight away from you",
  Sap: "on a hit, the target has disadvantage on its next attack roll before your next turn starts",
  Slow: "on a hit that deals damage, the target's speed drops by 10 ft until your next turn starts (doesn't stack)",
  Topple: "on a hit, the target makes a CON save (DC {dc}) or falls Prone",
  Vex: "on a hit that deals damage, you have advantage on your next attack roll against it before the end of your next turn",
}

function withOwnDice(name: string): WeaponProfile | undefined {
  const weapon = exactWeapon(name)
  if (weapon && ownDice(weapon)) return profile(weapon.name, weapon, weapon.bonus ?? 0, weapon.extra_damage)
  const magic = magicWeapon2024(name)
  // The 2024 text says only "determined by rarity", so the name is the source of the bonus; extras stay as text.
  return magic && profile(magic.name, magic.weapon!, nameBonus(magic.name))
}

/** A base weapon for a magic entry: must have dice of its own, so bases never chain. Shared with homebrew.ts's base_weapon check. */
export function baseWeaponProfile(name: string): WeaponProfile {
  const base = withOwnDice(name)
  if (!base) throw new Error(`Base weapon "${name}" not found, or has no damage dice of its own. Use an exact weapon name, e.g. "Longsword".`)
  return base
}

function onBase(magic: WeaponEntry, baseName: string): WeaponProfile {
  const base = baseWeaponProfile(baseName)
  return { ...base, name: `${magic.name} (${base.name})`, damage: [base.damage[0], ...extras(magic.extra_damage, base.damage[0].type)], bonus: magic.bonus ?? nameBonus(magic.name) }
}

/**
 * What a weapon attack rolls, by exact name only (a fuzzy match would silently roll another weapon's dice):
 * a weapon with its own dice (SRD 2024, or homebrew in the 2014 shape with optional extra_damage), then a
 * 2024 SRD magic weapon, then a magic entry on `baseWeapon` ("Flame Tongue" + "Longsword"), then a
 * homebrew weapon's own base_weapon.
 */
export function weaponProfile(name: string, options: { baseWeapon?: string } = {}): WeaponProfile {
  const own = withOwnDice(name)
  if (own) return own
  if (options.baseWeapon) {
    const variant = magicWeapon2024(`${name} ${options.baseWeapon}`)
    if (variant) return profile(variant.name, variant.weapon!, nameBonus(variant.name))
    const magic = magicEntry(name)
    if (!magic) throw new Error(`Magic weapon "${name}" not found. Use the exact name.`)
    return onBase(magic, options.baseWeapon)
  }
  const weapon = exactWeapon(name)
  if (weapon?.base_weapon) return onBase(weapon, weapon.base_weapon)
  if (weapon || magicEntry(name)) {
    throw new Error(`"${name}" has no damage dice of its own: give the inventory item a baseWeapon (e.g. "Longsword").`)
  }
  const closest = findWeapon2024(name) as WeaponEntry // throws its own "not found" when nothing is close
  throw new Error(`Weapon "${name}" not found (closest is "${closest.name}"). Use the exact name.`)
}


export function findSubclass2024(name: string): unknown {
  return findResource("subclasses", "subclass", name, { category: "subclasses" })
}

/** General adventuring gear (tools, potions, wondrous items, etc.) -- no list helper: 440 entries, too many to usefully enumerate (same call the 2014 srd/equipment and srd/monsters caches already made). */
export function findEquipment2024(name: string): unknown {
  return findResource("equipment", "equipment", name, { category: "equipment" })
}

/** A 2024 SRD or homebrew spell by name, e.g. "Fireball". */
export function findSpell2024(name: string): unknown {
  return findResource("spells", "spell", name, { category: "spells" })
}

/** Names of all 2024 SRD + homebrew spells, sorted alphabetically. */
export function listSpells2024(): string[] {
  return [...listResourceNames("spells"), ...readHomebrew<{ name: string }>("spells").map(s => s.name)].sort()
}

/** Names of the 2024 SRD + homebrew spells of this level (0 for cantrips) on a class's list. */
export function classSpells2024(className: string, level: number): string[] {
  return [
    ...readCategory<{ name: string; level: number; classes: { name: string }[] }>(srd2024Dir, "spells"),
    ...readHomebrew<{ name: string; level: number; classes: { name: string }[] }>("spells"),
  ]
    .filter(s => s.level === level && s.classes?.some(c => c.name.toLowerCase() === className.toLowerCase()))
    .map(s => s.name)
    .sort()
}

/** Names of every 2024 SRD + homebrew spell of this level (0 for cantrips), any class. */
export function spellsOfLevel2024(level: number): string[] {
  return [
    ...readCategory<{ name: string; level: number }>(srd2024Dir, "spells"),
    ...readHomebrew<{ name: string; level: number }>("spells"),
  ]
    .filter(s => s.level === level)
    .map(s => s.name)
    .sort()
}

export function findMagicItem2024(name: string): unknown {
  return findResource("magic-items", "magic item", name, { category: "magic-items" })
}

/**
 * Needs rarity alongside name (loot.ts), unlike listResourceNames's bare name list -- mirrors
 * srd.ts's listMagicItems() shape exactly, sourced from srd2024/ instead.
 */
let srdMagicItems2024: { name: string; rarity: string }[] | undefined
export function listMagicItems2024(): { name: string; rarity: string; homebrew?: true }[] {
  // Read once, as srd.ts's listMagicItems: only homebrew can change at runtime.
  srdMagicItems2024 ??= nameAndRarity(readCategory<RarityEntry>(srd2024Dir, "magic-items"))
  return [...srdMagicItems2024, ...nameAndRarity(readHomebrew<RarityEntry>("magic-items"))].sort(byName)
}

/**
 * Same call-time-computed approach as listMagicItems2024, for loot.ts's dual-ruleset mundane-gear
 * roll -- mirrors srd.ts's listEquipment() shape exactly, sourced from srd2024/equipment/ instead.
 * That single directory already contains every 2024 armor/weapon name too (Open5e's general
 * "equipment" bucket is a superset), so no armor/weapons-directory merge is needed here.
 */
export function listEquipment2024(): { name: string; homebrew?: true }[] {
  return [...readCategory<{ name: string; homebrew?: boolean }>(srd2024Dir, "equipment"), ...readHomebrew("equipment")]
    .map(d => ({ name: d.name, ...homebrewMark(d) }))
    .sort(byName)
}

export function listClasses2024(): string[] {
  return listResourceNames("classes")
}

/** Names only, so homebrew species are listed but unmarked here; their lookup carries the mark. */
export function listSpecies2024(): string[] {
  return [...listResourceNames("species"), ...readHomebrew<{ name: string }>("species").map(s => s.name)].sort()
}

/** Names only, so homebrew feats are listed but unmarked here; their lookup carries the mark. */
export function listFeats2024(): string[] {
  return [...listResourceNames("feats"), ...readHomebrew<{ name: string }>("feats").map(f => f.name)].sort()
}

/** Names only, so homebrew backgrounds are listed but unmarked here; their lookup carries the mark. */
export function listBackgrounds2024(): string[] {
  return [...listResourceNames("backgrounds"), ...readHomebrew<{ name: string }>("backgrounds").map(b => b.name)].sort()
}

/** Names only, so homebrew weapons are listed but unmarked here; their lookup carries the mark. */
export function listWeapons2024(): string[] {
  return [...listResourceNames("weapons"), ...homebrewWeapons().map(w => w.name)].sort()
}

/** Looks up a local/homebrew-only 2024 category (such as traps or hazards) by exact slug or fuzzy match. */
function findHomebrewOnly(category: string, label: string, name: string): unknown {
  const entries = readHomebrew<{ name: string }>(category)
  const slug = srdSlugify(name)
  const bySlug = new Map(entries.map(e => [srdSlugify(e.name), e]))
  const exact = bySlug.get(slug)
  if (exact) return exact
  const match = fuzzyMatch(slug, [...bySlug.keys()])
  if (match) return bySlug.get(match)!
  throw new Error(`${label} "${name}" not found`)
}

export function findTrap2024(name: string): unknown {
  return findHomebrewOnly("traps", "Trap", name)
}

export function listTraps2024(): string[] {
  return readHomebrew<{ name: string }>("traps").map(t => t.name).sort()
}

export function findHazard2024(name: string): unknown {
  return findHomebrewOnly("hazards", "Hazard", name)
}

export function listHazards2024(): string[] {
  return readHomebrew<{ name: string }>("hazards").map(h => h.name).sort()
}

/** Names only, so homebrew subclasses are listed but unmarked here; their lookup carries the mark. */
export function listSubclasses2024(): string[] {
  return [...listResourceNames("subclasses"), ...readHomebrew<{ name: string }>("subclasses").map(s => s.name)].sort()
}

const ABILITY_NAME_TO_KEY: Record<string, Ability> = {
  strength: "str",
  dexterity: "dex",
  constitution: "con",
  intelligence: "int",
  wisdom: "wis",
  charisma: "cha",
}

/** Maps a full ability name (e.g. "Strength", as used throughout the 2024 SRD data) to its Ability key. */
export function abilityKeyFromName(name: string): Ability {
  const key = ABILITY_NAME_TO_KEY[name.trim().toLowerCase()]
  if (!key) {
    throw new Error(`Unknown ability name: "${name}"`)
  }
  return key
}

/** All six Ability keys, in the SRD's canonical order (matches AbilityScores' field order). */
export const ABILITY_KEYS: Ability[] = ["str", "dex", "con", "int", "wis", "cha"]

export interface FeatAbilityIncrease {
  /**
   * Eligible abilities for this feat's built-in +1, in SRD-listed order. A single entry (e.g.
   * Great Weapon Master -> ["str"]) is auto-applicable with no caller input; 2-3 entries (e.g.
   * Athlete -> ["str", "dex"]) mean the feat offers a choice and the caller must disambiguate.
   * Empty when `requiresSavingThrowGap` is true -- there's no fixed list to choose from.
   */
  abilities: Ability[]
  /**
   * True only for Resilient's "choose one ability in which you lack saving throw proficiency"
   * phrasing -- the eligible set isn't named in the feat text at all, it has to be computed from
   * the character's own `savingThrowProficiencies` at apply time.
   */
  requiresSavingThrowGap: boolean
  /** The score cap when it isn't 20: an Epic Boon's "to a maximum of 30". */
  max?: number
}

const FEAT_ABILITY_INCREASE_RE = /Increase your ([A-Za-z, ]+?)(?:\s+score)? by 1, to a maximum of 20/i
const FEAT_SAVING_THROW_GAP_RE = /lack saving throw proficiency/i
const FEAT_ANY_ABILITY_RE = /Increase one ability score of your choice by 1, to a maximum of (\d+)/i

/**
 * Detects a 2024 "half-feat"'s built-in ability score increase from its `benefits` prose --
 * every 2024 General Feat that grants one uses this exact phrasing (e.g. "Increase your
 * Strength score by 1, to a maximum of 20." or "...Strength, Dexterity, or Wisdom score...").
 * Returns null for a feat with no such benefit (e.g. Alert, Skilled, most Origin feats).
 */
export function parseFeatAbilityIncrease(
  benefits: { desc: string }[],
): FeatAbilityIncrease | null {
  for (const benefit of benefits) {
    if (FEAT_SAVING_THROW_GAP_RE.test(benefit.desc)) {
      return { abilities: [], requiresSavingThrowGap: true }
    }
    const any = FEAT_ANY_ABILITY_RE.exec(benefit.desc)
    if (any) {
      const max = parseInt(any[1], 10)
      return { abilities: [...ABILITY_KEYS], requiresSavingThrowGap: false, ...(max !== 20 ? { max } : {}) }
    }
    const match = FEAT_ABILITY_INCREASE_RE.exec(benefit.desc)
    if (match) {
      const names = match[1]
        .replace(/,?\s+or\s+/g, ",")
        .split(",")
        .map(s => s.trim())
        .filter(Boolean)
      return { abilities: names.map(abilityKeyFromName), requiresSavingThrowGap: false }
    }
  }
  return null
}

/** Extracts the leading integer from a species' Speed trait desc, e.g. "30 feet" -> 30. */
export function parseSpeedFeet(desc: string): number {
  const match = /^(\d+)\s*feet/.exec(desc.trim())
  if (!match) {
    throw new Error(`Could not parse speed from: "${desc}"`)
  }
  return parseInt(match[1], 10)
}

/**
 * Extracts a species' size category from its Size trait desc, e.g. "Small (about 2-3 feet tall)"
 * -> "Small". Two cached species (Human, Tiefling) offer a size choice at character creation
 * ("Medium... or Small..., chosen when you select this species") with no source of truth
 * anywhere on Character recording which one a player picked -- returns undefined for that shape
 * rather than guessing the leading token.
 */
export function parseSizeCategory(desc: string): string | undefined {
  if (/chosen when you select this species/i.test(desc)) {
    return undefined
  }
  const match = /^([A-Za-z]+)/.exec(desc.trim())
  if (!match) {
    throw new Error(`Could not parse size category from: "${desc}"`)
  }
  return match[1]
}

/** Finds a species' HP-increasing trait (e.g. Dwarf's Dwarven Toughness), if it has one. */
export function findSpeciesHPTrait(
  traits: Array<{ name: string; desc: string }>,
): { name: string; desc: string } | undefined {
  return traits.find(t => /Hit Point maximum increases by/i.test(t.desc))
}

/**
 * Parses an HP-increasing trait's desc (e.g. "Your Hit Point maximum increases by 1, and it
 * increases by 1 again whenever you gain a level.") into a creation-time bonus and a
 * per-level bonus (0 if the trait doesn't grant a per-level increase).
 */
export function parseHPIncreaseTrait(desc: string): { atCreation: number; perLevel: number } {
  const match =
    /Hit Point maximum increases by (\d+)(?:.*?increases by (\d+) again whenever you gain a level)?/is.exec(
      desc,
    )
  if (!match) {
    throw new Error(`Could not parse HP increase from: "${desc}"`)
  }
  return { atCreation: parseInt(match[1], 10), perLevel: match[2] ? parseInt(match[2], 10) : 0 }
}

/**
 * Splits an equipment option's comma-joined text (e.g. "Chain Mail, Greatsword, Flail, 8
 * Javelins, Dungeoneer's Pack, and 4 GP") into individual item strings. Best-effort, like
 * this file's other free-text parsers -- assumes no item name itself contains a comma.
 */
export function splitEquipmentItems(text: string): string[] {
  return text
    .split(/,\s*(?:and\s+)?/)
    .map(s => s.trim())
    .filter(Boolean)
}

let gearWords: Set<string> | undefined

/**
 * Rejoins words this data split with a stray space ("Ar cane Focus (orb)" -> "Arcane Focus (orb)",
 * "Leather Ar mor" -> "Leather Armor"), like parseSkillChoice does for skills: two adjacent pieces
 * merge when together they form a word from SRD item/spell names and one piece alone doesn't.
 */
export function repairSplitWords(text: string): string {
  gearWords ??= new Set(
    ["armor", "weapons", "equipment", "magic-items", "spells"]
      .flatMap(listResourceNames)
      .flatMap(name => name.toLowerCase().match(/[a-z']+/g) ?? []),
  )
  const known = (w: string) => gearWords!.has(w.toLowerCase())
  const tokens = text.split(" ")
  const out: string[] = []
  for (const token of tokens) {
    const prev = out[out.length - 1]
    if (prev && /^[A-Za-z']+$/.test(prev) && /^[a-z']+$/.test(token) && known(prev + token) && !(known(prev) && known(token))) {
      out[out.length - 1] = prev + token
    } else {
      out.push(token)
    }
  }
  return out.join(" ")
}

/** Parses a class's hit_dice field (e.g. "D10") into its numeric die size (10). */
export function parseHitDieSize(hitDice: string): number {
  const match = /^D(\d+)$/i.exec(hitDice.trim())
  if (!match) {
    throw new Error(`Could not parse hit die size from: "${hitDice}"`)
  }
  return parseInt(match[1], 10)
}

/** Parses a class's CORE_TRAITS_TABLE markdown (e.g. "|Hit Point Die|D10 per Fighter level|...") into a row-label -> row-text map. */
export function parseCoreTraitsTable(desc: string): Record<string, string> {
  const table: Record<string, string> = {}
  for (const line of desc.split("\n")) {
    const match = /^\|([^|]*)\|([^|]*)\|$/.exec(line.trim())
    if (!match) {
      continue
    }
    const [, label, value] = match
    if (!label.trim() || label.trim() === "---") {
      continue
    }
    table[label.trim()] = value.trim()
  }
  return table
}

/** The 18 canonical 5e skill names. */
export const SKILL_NAMES = [
  "Acrobatics",
  "Animal Handling",
  "Arcana",
  "Athletics",
  "Deception",
  "History",
  "Insight",
  "Intimidation",
  "Investigation",
  "Medicine",
  "Nature",
  "Perception",
  "Performance",
  "Persuasion",
  "Religion",
  "Sleight of Hand",
  "Stealth",
  "Survival",
] as const

function normalizeSkillKey(name: string): string {
  return name.replace(/\s+/g, "").toLowerCase()
}

const SKILL_BY_NORMALIZED_KEY: Record<string, string> = Object.fromEntries(
  SKILL_NAMES.map(name => [normalizeSkillKey(name), name]),
)

/**
 * Parses a "Skill Proficiencies" choice, e.g. "Choose 2: Acrobatics, Animal Handling, ..."
 * or Bard's "Choose any 3 skills", into a count plus the eligible skill names. Tolerant of
 * this data's whitespace-corruption artifacts (e.g. "Na ture", "In sight") by normalizing
 * whitespace before matching against the canonical skill list, then returning the clean name.
 */
export function parseSkillChoice(desc: string): { count: number; options: string[] } {
  const match = /^Choose\s+(any\s+)?(\d+)\s*:?\s*(.*)$/i.exec(desc.trim())
  if (!match) {
    throw new Error(`Could not parse skill choice from: "${desc}"`)
  }
  const [, isAny, countStr, rest] = match
  const count = parseInt(countStr, 10)
  if (isAny) {
    return { count, options: [...SKILL_NAMES] }
  }
  const candidates = rest
    .replace(/\bor\b/gi, ",")
    .split(",")
    .map(c => c.trim().replace(/\.+$/, ""))
    .filter(Boolean)
  const options = candidates.map(candidate => {
    const resolved = SKILL_BY_NORMALIZED_KEY[normalizeSkillKey(candidate)]
    if (!resolved) {
      throw new Error(`Unknown skill in choice text: "${candidate}"`)
    }
    return resolved
  })
  return { count, options }
}

/**
 * Parses a lettered equipment choice, e.g. "Choose A, B, or C: (A) Chain Mail, ...; (B) ...;
 * or (C) 155 GP" (class data) or "*Choose A or B:* (A) ...; or (B) 50 GP" (background data,
 * markdown-bold-wrapped), into a letter -> resolved-text map. Kept as one descriptive string
 * per letter rather than itemized -- that's what a GM narrates anyway, and item text has
 * enough irregular shape (parenthetical sub-choices, quantities) to make itemizing fragile.
 */
export function parseEquipmentChoice(desc: string): Record<string, string> {
  const cleaned = desc.replace(/\*/g, "")
  const prefixMatch = /^\s*Choose\s+[A-Z](?:,\s*[A-Z])*(?:,?\s*or\s*[A-Z])?\s*:\s*/i.exec(
    cleaned,
  )
  if (!prefixMatch) {
    throw new Error(`Could not parse equipment choice from: "${desc}"`)
  }
  const rest = cleaned.slice(prefixMatch[0].length)
  const options: Record<string, string> = {}
  const optionRe = /\(([A-Z])\)\s*(.*?)(?=;\s*(?:or\s+)?\([A-Z]\)|$)/g
  let match: RegExpExecArray | null
  while ((match = optionRe.exec(rest)) !== null) {
    const [, letter, text] = match
    options[letter] = text.trim().replace(/;\s*$/, "").trim()
  }
  if (Object.keys(options).length === 0) {
    throw new Error(`No equipment options found in: "${desc}"`)
  }
  return options
}

/**
 * Parses a class's "Unarmored Defense" feature desc (e.g. Barbarian's "10 plus your Dexterity
 * and Constitution modifiers", Monk's "...Dexterity and Wisdom modifiers") into the ability
 * keys added on top of the base 10.
 */
export function parseUnarmoredDefenseAbilities(desc: string): Ability[] {
  const match = /10 plus your (.+?) modifiers?/i.exec(desc)
  if (!match) {
    throw new Error(`Could not parse Unarmored Defense abilities from: "${desc}"`)
  }
  return match[1]
    .split(/,|\band\b/i)
    .map(s => s.trim())
    .filter(Boolean)
    .map(abilityKeyFromName)
}

export interface ParsedArmorClass {
  base: number
  dexBonus: boolean
  maxBonus?: number
}

/**
 * Parses a 2024 SRD armor's ac_display field, which comes in exactly three shapes:
 * "18", "11 + Dex modifier", and "14 + Dex modifier (max 2)".
 */
export function parseArmorClassDisplay(acDisplay: string): ParsedArmorClass {
  const match =
    /^(\d+)(?:\s*\+\s*Dex modifier(?:\s*\(max\s*(\d+)\))?)?$/.exec(
      acDisplay.trim(),
    )
  if (!match) {
    throw new Error(`Could not parse armor class from: "${acDisplay}"`)
  }
  const [, baseStr, maxBonusStr] = match
  const base = parseInt(baseStr, 10)
  const dexBonus = acDisplay.includes("Dex modifier")
  return maxBonusStr
    ? { base, dexBonus, maxBonus: parseInt(maxBonusStr, 10) }
    : { base, dexBonus }
}
