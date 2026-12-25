/**
 * Live Party Sheet service backing the `ui://dnd/party` MCP App side pane.
 * Reads the active campaign (secret-free), resolved party characters, Harptos worldClock,
 * SRD 2024 spell/mastery/hit-die details, and optional versioned campaign portraits from
 * `<campaignsDir>/<kebab-slug>/portraits/`.
 * Computes a fast stat-based fingerprint so the open side pane can auto-refresh with near-zero
 * overhead whenever any tool writes updated time, HP, resources, gold, items, or portraits.
 *
 * No MCP/transport imports.
 */

import crypto from "crypto"
import fs from "fs"
import path from "path"
import { atomicWriteFileSync } from "./atomicWrite.js"
import { worldClockView, type WorldClockView } from "./calendar.js"
import { DEFAULT_CHAOS } from "./dice.js"
import { dataDir } from "./paths.js"
import { getActiveName, exists as campaignExists, load as loadCampaign, slugify as slugifyCampaign } from "./campaignStore.js"
import { slugify as slugifyCharacter } from "./characterStore.js"
import {
  abilityModifier,
  hasSkill,
  xpThresholdForLevel,
  type Ability,
  type Character,
  type InventoryItem,
} from "./character.js"
import { resolveHitDieSize } from "./characterBuilder.js"
import { encounterSnapshotFile, initiativeModifier } from "./encounterService.js"
import { resolvePartyCharacters } from "./party.js"
import { buildItemSpec, buildPartyArmory, inferEquipSlot, type PartyArmoryPayload } from "./partyInventory.js"
import {
  findArmor2024,
  findClass2024,
  findFeat2024,
  findSpecies2024,
  findSpell2024,
  findSubclass2024,
  listSpecies2024,
  MASTERY_EFFECTS,
  weaponProfile,
} from "./srd2024.js"
import { characterView } from "./views.js"

const ABILITIES: readonly Ability[] = ["str", "dex", "con", "int", "wis", "cha"]

const SKILLS: readonly { name: string; ability: Ability }[] = [
  { name: "Acrobatics", ability: "dex" },
  { name: "Animal Handling", ability: "wis" },
  { name: "Arcana", ability: "int" },
  { name: "Athletics", ability: "str" },
  { name: "Deception", ability: "cha" },
  { name: "History", ability: "int" },
  { name: "Insight", ability: "wis" },
  { name: "Intimidation", ability: "cha" },
  { name: "Investigation", ability: "int" },
  { name: "Medicine", ability: "wis" },
  { name: "Nature", ability: "int" },
  { name: "Perception", ability: "wis" },
  { name: "Performance", ability: "cha" },
  { name: "Persuasion", ability: "cha" },
  { name: "Religion", ability: "int" },
  { name: "Sleight of Hand", ability: "dex" },
  { name: "Stealth", ability: "dex" },
  { name: "Survival", ability: "wis" },
]

export type EquipmentSlotIcon =
  | "shield"
  | "blade"
  | "dagger"
  | "bow"
  | "mace"
  | "staff"
  | "book"
  | "relic"
  | "cloak"
  | "pouch"
  | "trap"

export interface TooltipInfo {
  title: string
  subtitle?: string
  meta?: string[]
  body?: string
}

export interface EquipmentSlotCard {
  slot: string
  icon: EquipmentSlotIcon
  item: string
  detail: string
  status: string
  tooltip?: TooltipInfo
}

export interface WeaponMasteryDetail {
  weapon: string
  mastery: string
  note: string
}

export interface SpellDetail {
  label: string
  name: string
  levelLabel: string
  castingTime?: string
  range?: string
  duration?: string
  components?: string
  desc?: string
}

export interface SpellGroups {
  cantrips: SpellDetail[]
  prepared: SpellDetail[]
  freeCast: SpellDetail[]
}

export interface FeatureDetail {
  name: string
  tag: string
  desc: string
  fullDesc?: string
}

export interface PortraitVersionEntry {
  version: number
  createdAt?: string
  level?: number
  upper?: string
  fullbody?: string
  meta?: string
  equipmentSnapshot?: string[]
  notes?: string
}

export interface PortraitManifestCharacter {
  name?: string
  activeVersion?: number
  /** Optional relative path inside portraits/ overriding the upper-body portrait independently of activeVersion. */
  activeUpper?: string
  /** Optional relative path inside portraits/ overriding the full-body portrait independently of activeVersion. */
  activeFullbody?: string
  versions?: PortraitVersionEntry[]
}

export interface PortraitGalleryItem {
  relativePath: string
  label: string
  group: string
  variantHint: "upper" | "fullbody" | "any"
  version?: number
  isActiveUpper: boolean
  isActiveFullbody: boolean
  sizeBytes: number
  equipmentSnapshot?: string[]
  notes?: string
}

export interface CharacterPortraitGalleryResult {
  campaignName: string
  characterName: string
  characterSlug: string
  folderHint: string
  activeVersion: number | null
  activeUpper: string | null
  activeFullbody: string | null
  items: PortraitGalleryItem[]
}

export interface SetCharacterPortraitInput {
  characterName: string
  variant: "upper" | "fullbody"
  /** Switch to an existing relative path inside the campaign's portraits/ folder. */
  relativePath?: string
  /** Switch both upper and fullbody to a version folder v<N> (clears per-slot overrides). */
  version?: number
  /** Upload a new image as a base64 data URI (saved append-only under <character>/custom/). */
  uploadDataUri?: string
  /** Optional original file name hint when uploading. */
  fileName?: string
}

export interface PortraitManifest {
  campaign?: string
  artStyle?: string
  characters?: Record<string, PortraitManifestCharacter>
}

export interface PortraitMeta {
  hasUpper: boolean
  hasFullbody: boolean
  activeVersion: number | null
  portraitHash: string | null
  equipmentSnapshot?: string[]
  notes?: string
}

export interface PartySheetCharacter {
  sheet: ReturnType<typeof characterView>
  effectiveScores: Record<Ability, number>
  abilityModifiers: Record<Ability, number>
  savingThrows: Record<Ability, { modifier: number; proficient: boolean }>
  skills: { name: string; ability: Ability; modifier: number; proficient: boolean; expertise: boolean }[]
  passivePerception: number
  initiative: number
  initiativeNote: string
  hitDie: string
  acNote: string
  equipmentSlots: EquipmentSlotCard[]
  itemTooltips: Record<string, TooltipInfo>
  weaponMasteryDetails: WeaponMasteryDetail[]
  spellGroups: SpellGroups | null
  features: FeatureDetail[]
  xpCurrentLevelFloor: number
  xpNextLevel: number | null
  xpProgressPct: number
  readyToLevel: boolean
  portrait: PortraitMeta
}

export interface PartySheetPayload {
  hasCampaign: boolean
  unchanged?: boolean
  hash: string
  campaign?: {
    name: string
    setting: string | null
    stakes: string | null
    currentSummary: string
    chaos: number
    worldClock: WorldClockView | null
    activeQuests: { name: string; escalation?: string; progress?: { marked: number; needed: number } }[]
  }
  party?: PartySheetCharacter[]
  armory?: PartyArmoryPayload
  skipped?: string[]
  message?: string
}

export interface CharacterPortraitResult {
  characterName: string
  variant: "upper" | "fullbody"
  version: number
  mimeType: string
  dataUri: string
  equipmentSnapshot?: string[]
  notes?: string
}

/** Converts a campaign or character name into the workspace kebab-case slug ("The Fen's Bargain" -> "the-fens-bargain"). */
export function toKebabSlug(name: string): string {
  return name
    .trim()
    .replace(/['’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/** Directory containing per-campaign asset folders (`<campaign-slug>/portraits/`). */
export function campaignsAssetsRoot(): string {
  return process.env.DND_MCP_CAMPAIGNS_DIR || path.resolve(dataDir, "../campaigns")
}

function portraitsDirForCampaign(campaignName: string): string {
  return path.join(campaignsAssetsRoot(), toKebabSlug(campaignName), "portraits")
}

function statToken(filePath: string): string {
  try {
    const st = fs.statSync(filePath)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return "missing"
  }
}

/** Ensures a relative manifest path stays strictly inside `rootDir` (blocks path traversal). */
function resolveSafeInside(rootDir: string, relativePath: string): string | null {
  const resolvedRoot = path.resolve(rootDir)
  const target = path.resolve(resolvedRoot, relativePath)
  const rel = path.relative(resolvedRoot, target)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null
  return target
}

function readPortraitManifest(portraitsDir: string): PortraitManifest | null {
  const manifestPath = path.join(portraitsDir, "manifest.json")
  if (!fs.existsSync(manifestPath)) return null
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    return raw && typeof raw === "object" ? (raw as PortraitManifest) : null
  } catch {
    return null
  }
}

function findPortraitEntry(
  manifest: PortraitManifest | null,
  characterName: string,
): { key: string; entry: PortraitManifestCharacter } | null {
  if (!manifest?.characters) return null
  const kebab = toKebabSlug(characterName)
  const lower = characterName.trim().toLowerCase()
  for (const [key, entry] of Object.entries(manifest.characters)) {
    if (
      key === kebab ||
      key.toLowerCase() === lower ||
      (entry.name && (entry.name.trim().toLowerCase() === lower || toKebabSlug(entry.name) === kebab))
    ) {
      return { key, entry }
    }
  }
  return null
}

function toPosixRel(rootDir: string, fullPath: string): string {
  return path.relative(rootDir, fullPath).split(path.sep).join("/")
}

function resolvePortraitFiles(
  campaignName: string,
  characterName: string,
  manifest: PortraitManifest | null,
): {
  upperPath: string | null
  fullbodyPath: string | null
  upperRel: string | null
  fullbodyRel: string | null
  activeVersion: number | null
  equipmentSnapshot?: string[]
  notes?: string
} {
  const portraitsDir = portraitsDirForCampaign(campaignName)
  const matched = findPortraitEntry(manifest, characterName)
  if (matched) {
    const activeVerNum = matched.entry.activeVersion ?? matched.entry.versions?.[matched.entry.versions.length - 1]?.version ?? 1
    const ver =
      matched.entry.versions?.find(v => v.version === activeVerNum) ??
      matched.entry.versions?.[matched.entry.versions.length - 1]
    const defaultUpperRel = ver?.upper ?? `${matched.key}/v${activeVerNum}/upper.jpg`
    const defaultFullRel = ver?.fullbody ?? `${matched.key}/v${activeVerNum}/fullbody.jpg`
    const upperOverride = matched.entry.activeUpper ? resolveSafeInside(portraitsDir, matched.entry.activeUpper) : null
    const fullOverride = matched.entry.activeFullbody ? resolveSafeInside(portraitsDir, matched.entry.activeFullbody) : null
    const upperDefault = resolveSafeInside(portraitsDir, defaultUpperRel)
    const fullDefault = resolveSafeInside(portraitsDir, defaultFullRel)
    const upperPath =
      upperOverride && fs.existsSync(upperOverride)
        ? upperOverride
        : upperDefault && fs.existsSync(upperDefault)
          ? upperDefault
          : null
    const fullbodyPath =
      fullOverride && fs.existsSync(fullOverride)
        ? fullOverride
        : fullDefault && fs.existsSync(fullDefault)
          ? fullDefault
          : null
    return {
      upperPath,
      fullbodyPath,
      upperRel: upperPath ? toPosixRel(portraitsDir, upperPath) : null,
      fullbodyRel: fullbodyPath ? toPosixRel(portraitsDir, fullbodyPath) : null,
      activeVersion: upperPath || fullbodyPath ? activeVerNum : null,
      equipmentSnapshot: ver?.equipmentSnapshot,
      notes: ver?.notes,
    }
  }
  const kebab = toKebabSlug(characterName)
  const upperFallback = resolveSafeInside(portraitsDir, `${kebab}/v1/upper.jpg`)
  const fullFallback = resolveSafeInside(portraitsDir, `${kebab}/v1/fullbody.jpg`)
  const upperPath = upperFallback && fs.existsSync(upperFallback) ? upperFallback : null
  const fullbodyPath = fullFallback && fs.existsSync(fullFallback) ? fullFallback : null
  return {
    upperPath,
    fullbodyPath,
    upperRel: upperPath ? toPosixRel(portraitsDir, upperPath) : null,
    fullbodyRel: fullbodyPath ? toPosixRel(portraitsDir, fullbodyPath) : null,
    activeVersion: upperPath || fullbodyPath ? 1 : null,
  }
}

function mimeForImagePath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".webp") return "image/webp"
  return "image/jpeg"
}

const fmtSigned = (n: number) => (n >= 0 ? `+${n}` : `${n}`)

function safeWeaponInfo(
  itemName: string,
  baseWeapon?: string,
): { detail: string; isRanged: boolean; icon: EquipmentSlotIcon; tooltip: TooltipInfo } | null {
  const focusParen = itemName.trim().match(/^(?:arcane|druidic)\s+focus\s*\(([^)]+)\)$/i)?.[1]?.trim()
  const stripped = itemName.replace(/^\d+\s+/, "").replace(/s$/i, "")
  for (const candidate of [baseWeapon, focusParen, itemName, stripped].filter((x): x is string => Boolean(x))) {
    try {
      const wp = weaponProfile(candidate)
      if (!wp) continue
      const dmg = wp.damage.map(d => `${d.dice} ${d.type}`).join(" + ")
      const props = [wp.finesse ? "Finesse" : null, wp.ranged ? "Ranged" : "Melee", wp.mastery ? wp.mastery.name : null]
        .filter(Boolean)
        .join(" · ")
      const lower = candidate.toLowerCase()
      const icon: EquipmentSlotIcon =
        lower.includes("bow") || lower.includes("crossbow") || lower.includes("sling")
          ? "bow"
          : lower.includes("dagger") || lower.includes("dart")
            ? "dagger"
            : lower.includes("mace") || lower.includes("hammer") || lower.includes("flail") || lower.includes("club")
              ? "mace"
              : lower.includes("staff") || lower.includes("spear") || lower.includes("halberd") || lower.includes("glaive")
                ? "staff"
                : "blade"
      const masteryName = wp.mastery?.name
      const masteryEffect = masteryName && MASTERY_EFFECTS[masteryName]
        ? `${masteryName}: ${MASTERY_EFFECTS[masteryName].charAt(0).toUpperCase() + MASTERY_EFFECTS[masteryName].slice(1)}.`
        : undefined
      const meta = [dmg, wp.ranged ? "Ranged Weapon" : "Melee Weapon", ...(wp.finesse ? ["Finesse"] : []), ...(wp.bonus ? [`+${wp.bonus} Magic`] : [])]
      return {
        detail: `${dmg}${props ? ` · ${props}` : ""}`,
        isRanged: wp.ranged,
        icon,
        tooltip: {
          title: itemName,
          subtitle: `${wp.name} · 2024 SRD Weapon`,
          meta,
          body: masteryEffect,
        },
      }
    } catch {
      // Not an SRD weapon
    }
  }
  return null
}

function safeArmorTooltip(it: InventoryItem): TooltipInfo | null {
  const candidates = [it.baseArmor, it.name].filter((x): x is string => Boolean(x))
  for (const c of candidates) {
    try {
      const doc = findArmor2024(c) as
        | { name?: string; category?: string; ac_display?: string; grants_stealth_disadvantage?: boolean; strength_score_required?: number | null }
        | undefined
      if (!doc) continue
      const isShield = /\bshield\b/i.test(doc.name ?? c)
      const subtitle = isShield
        ? "Shield · 2024 SRD"
        : `${doc.category ? doc.category.charAt(0).toUpperCase() + doc.category.slice(1) : "Armor"} Armor · 2024 SRD`
      const meta: string[] = [isShield ? "+2 AC" : `AC ${doc.ac_display ?? ""}`]
      if (doc.grants_stealth_disadvantage) meta.push("Stealth Disadvantage")
      if (doc.strength_score_required) meta.push(`STR ${doc.strength_score_required}+`)
      if (it.acBonus) meta.push(`Bonus +${it.acBonus} AC`)
      return {
        title: it.name,
        subtitle,
        meta,
        body: it.equipped ? "Currently worn/equipped and factored into Effective AC." : "Carried in pack (not currently equipped).",
      }
    } catch {
      // Not SRD armor
    }
  }
  return null
}

const GEAR_TOOLTIP_NOTES: ReadonlyArray<{ test: RegExp; subtitle: string; body: string }> = [
  {
    test: /^arcane focus\s*\([^)]+\)$/i,
    subtitle: "Arcane Spellcasting Focus & Weapon",
    body: "Doubles as both a weapon and an Arcane Focus: replaces non-costly Material (M) spell components while held, and the same hand can perform Somatic (S) gestures.",
  },
  {
    test: /\barcane focus\b|\bwand\b|\borb\b|\bcrystal\b/i,
    subtitle: "Arcane Spellcasting Focus",
    body: "Replaces non-costly Material (M) spell components for arcane spells while held. The same hand can also perform Somatic (S) gestures for spells with M components.",
  },
  {
    test: /\bholy symbol\b/i,
    subtitle: "Divine Spellcasting Focus",
    body: "Cleric & Paladin spellcasting focus: replaces non-costly Material (M) spell components while held, worn visibly (e.g. amulet), or emblazoned on a Shield.",
  },
  {
    test: /\bdruidic focus\b/i,
    subtitle: "Druidic Spellcasting Focus",
    body: "Replaces non-costly Material (M) spell components for Druid & Ranger spells while held.",
  },
  {
    test: /\bcomponent pouch\b/i,
    subtitle: "Spellcasting Pouch",
    body: "Belt pouch containing all standard non-costly Material (M) spell components; requires a free hand to access while casting.",
  },
  {
    test: /\bspellbook\b/i,
    subtitle: "Wizard's Grimoire",
    body: "Records your known Wizard spells. Needed to swap prepared spells after a Long Rest or cast Ritual spells directly from the book (+10 min, no slot spent).",
  },
  {
    test: /\bthieves'? tools\b/i,
    subtitle: "Utility Toolkit",
    body: "Used to pick locks and disarm traps (Dexterity check; adds Proficiency Bonus if proficient, or ×2 with Expertise).",
  },
  {
    test: /\bhealer'?s kit\b/i,
    subtitle: "Medical Kit (10 Uses)",
    body: "As a Utilize action, expend one use to stabilize a creature at 0 HP without needing a Wisdom (Medicine) check.",
  },
  {
    test: /\bcaltrops\b/i,
    subtitle: "Tactical Hazard",
    body: "Utilize action to scatter over a 5-ft square. Creatures entering must pass a DC 15 DEX save or stop moving, take 1 piercing damage, and have Speed reduced to 0 until next turn.",
  },
  {
    test: /\bhunting trap\b/i,
    subtitle: "Tactical Hazard",
    body: "Utilize action to set in an adjacent 5-ft square. Stepping on it triggers a DC 13 DEX save or 1d4 piercing damage and Restrained until freed (DC 13 STR check).",
  },
  {
    test: /\brobe\b|\bclothes\b|\bvestments\b/i,
    subtitle: "Mundane Clothing",
    body: "Ordinary attire with no Armor Class value or mechanical combat effect.",
  },
  {
    test: /\b(burglar'?s|priest'?s|scholar'?s|explorer'?s|dungeoneer'?s|diplomat'?s|entertainer'?s)\s+pack\b/i,
    subtitle: "Adventuring Pack",
    body: "Standard travel kit containing backpack, rations, light sources, waterskin, and everyday adventuring gear.",
  },
  {
    test: /\b(arrows?|bolts?|quiver)\b/i,
    subtitle: "Ammunition",
    body: "Used with bows or crossbows. After a fight, you can spend 1 minute to recover half of the ammunition you fired.",
  },
  {
    test: /\b(supplies|tools|kit)\b/i,
    subtitle: "Artisan's Tools / Kit",
    body: "Used for crafting, inspections, or specialized skill checks (adds Proficiency Bonus if proficient).",
  },
]

function buildItemTooltip(it: InventoryItem): TooltipInfo {
  const weapon = safeWeaponInfo(it.name, it.baseWeapon)
  const gearRule = GEAR_TOOLTIP_NOTES.find(g => g.test.test(it.name))
  if (weapon) {
    const bonusMeta: string[] = []
    if (it.attackBonus) bonusMeta.push(`${fmtSigned(it.attackBonus)} attack`)
    if (it.damageBonus) bonusMeta.push(`${fmtSigned(it.damageBonus)} damage`)
    const combinedBody = [gearRule?.body, weapon.tooltip.body].filter(Boolean).join("\n")
    return {
      ...weapon.tooltip,
      subtitle: gearRule ? `${gearRule.subtitle} · ${weapon.tooltip.subtitle}` : weapon.tooltip.subtitle,
      meta: [...(weapon.tooltip.meta ?? []), ...bonusMeta, it.equipped ? "Equipped" : "Carried"],
      ...(combinedBody ? { body: combinedBody } : {}),
    }
  }
  const armor = safeArmorTooltip(it)
  if (armor) return armor

  const meta: string[] = [it.equipped ? "Equipped" : "Carried"]
  if (it.slot) meta.push(`Slot: ${it.slot}`)
  if (it.quantity && it.quantity > 1) meta.push(`Qty ×${it.quantity}`)
  if (it.acBonus) meta.push(`${fmtSigned(it.acBonus)} AC`)
  if (it.savingThrowBonus) meta.push(`${fmtSigned(it.savingThrowBonus)} saves`)
  if (it.abilityCheckBonus) meta.push(`${fmtSigned(it.abilityCheckBonus)} checks`)
  if (it.resistances?.length) meta.push(`Resist: ${it.resistances.join(", ")}`)
  return {
    title: it.name,
    subtitle: gearRule?.subtitle ?? (it.slot ? `Gear · ${it.slot}` : "Inventory Item"),
    meta,
    ...(gearRule ? { body: gearRule.body } : {}),
  }
}

function singularizePairedWeapon(name: string): { isPaired: boolean; singular: string } {
  const m = name.trim().match(/^(\d+)\s+(.+)$/)
  if (!m) return { isPaired: false, singular: name.trim() }
  const count = Number.parseInt(m[1], 10)
  if (!Number.isFinite(count) || count < 2) return { isPaired: false, singular: name.trim() }
  let base = m[2].trim()
  if (/s$/i.test(base) && base.length > 3) base = base.slice(0, -1)
  return { isPaired: true, singular: base }
}

/**
 * Derives 6 fixed, deterministic CRPG equipment slots (3 left: Armor, Off-Hand, Accessory;
 * 3 right: Main Hand, Ranged, Focus / Tools / Accessory 2) strictly from what is actually EQUIPPED
 * (plus class focus/tools in slot 6), so unequipped backpack loot never leaks into worn slots.
 */
function deriveEquipmentSlots(character: Character): EquipmentSlotCard[] {
  const inv: InventoryItem[] = character.inventory ?? []
  const equipped = inv.filter(it => it.equipped)

  const equippedArmor = equipped.find(it => inferEquipSlot(it) === "armor")
  const equippedShield = equipped.find(it => inferEquipSlot(it) === "shield")
  const equippedAccessories = equipped.filter(it => inferEquipSlot(it) === "accessory")
  const equippedWeapons = equipped
    .filter(it => inferEquipSlot(it) === "weapon")
    .map(it => ({ item: it, info: safeWeaponInfo(it.name, it.baseWeapon), paired: singularizePairedWeapon(it.name) }))
    .sort((a, b) => (b.item.equippedAt ?? 0) - (a.item.equippedAt ?? 0))

  // Honor explicit `item.hand` ("main" | "off" | "ranged") first; fall back to range & recency for untagged items
  const explicitMain = equippedWeapons.find(w => w.item.hand === "main") ?? null
  const explicitOff = equippedWeapons.find(w => w.item.hand === "off") ?? null
  const explicitRanged = equippedWeapons.find(w => w.item.hand === "ranged") ?? null

  const untaggedMelee = equippedWeapons.filter(w => !w.item.hand && !w.info?.isRanged)
  const untaggedRanged = equippedWeapons.filter(w => !w.item.hand && w.info?.isRanged)

  const primaryMelee = explicitMain ?? untaggedMelee[0] ?? null
  const secondaryMelee = explicitOff ?? untaggedMelee.find(w => w !== primaryMelee) ?? null
  const primaryRanged = explicitRanged ?? untaggedRanged[0] ?? null

  // Paired Light weapon entry like legacy "2 Daggers" splits cleanly into Main Hand + Off-Hand
  // only when no Shield and no second melee weapon are equipped.
  const pairedOffHand = !equippedShield && !secondaryMelee && primaryMelee && primaryMelee.paired.isPaired ? primaryMelee : null

  // Slot 1 (Left 1): Armor
  const armorSlot: EquipmentSlotCard = equippedArmor
    ? {
        slot: "Armor",
        icon: "shield",
        item: equippedArmor.name,
        detail: equippedArmor.acBonus ? `Equipped armor · +${equippedArmor.acBonus} Magic AC` : buildACNote(character, abilityModifier(character.effectiveAbilityScores().dex)),
        status: "Equipped",
        tooltip: buildItemTooltip(equippedArmor),
      }
    : {
        slot: "Armor",
        icon: "cloak",
        item: "Unarmored",
        detail: `Base AC ${character.effectiveAC()} (no armor worn)`,
        status: "Empty",
      }

  // Slot 2 (Left 2): Off-Hand (Shield or Dual-Wield off-hand weapon)
  let offHandSlot: EquipmentSlotCard
  if (equippedShield) {
    offHandSlot = {
      slot: "Off-Hand",
      icon: "shield",
      item: equippedShield.name,
      detail: equippedShield.acBonus ? `+${2 + equippedShield.acBonus} AC (+${equippedShield.acBonus} Magic)` : "+2 AC when wielded",
      status: "Equipped",
      tooltip: buildItemTooltip(equippedShield),
    }
  } else if (pairedOffHand) {
    offHandSlot = {
      slot: "Off-Hand",
      icon: pairedOffHand.info?.icon ?? "dagger",
      item: pairedOffHand.paired.singular,
      detail: `${pairedOffHand.info?.detail ?? "Off-hand weapon"} · Paired`,
      status: "Dual-Wield",
      tooltip: buildItemTooltip(pairedOffHand.item),
    }
  } else if (secondaryMelee) {
    const isDualWield = Boolean(primaryMelee && buildItemSpec(primaryMelee.item).isLight && buildItemSpec(secondaryMelee.item).isLight)
    offHandSlot = {
      slot: "Off-Hand",
      icon: secondaryMelee.info?.icon ?? "blade",
      item: secondaryMelee.paired.isPaired ? secondaryMelee.paired.singular : secondaryMelee.item.name,
      detail: secondaryMelee.info?.detail ?? "Off-hand weapon",
      status: isDualWield ? "Dual-Wield" : "Equipped",
      tooltip: buildItemTooltip(secondaryMelee.item),
    }
  } else {
    offHandSlot = {
      slot: "Off-Hand",
      icon: "shield",
      item: "Empty",
      detail: "Shield or off-hand light weapon",
      status: "Empty",
    }
  }

  // Slot 3 (Left 3): Accessory 1 (strictly equipped)
  const acc1 = equippedAccessories[0]
  const accessorySlot: EquipmentSlotCard = acc1
    ? {
        slot: "Accessory 1",
        icon: "relic",
        item: acc1.name,
        detail: buildItemTooltip(acc1).meta?.filter(m => m !== "Equipped" && !m.startsWith("Slot:")).join(" · ") || "Equipped magic item",
        status: "Equipped",
        tooltip: buildItemTooltip(acc1),
      }
    : {
        slot: "Accessory 1",
        icon: "relic",
        item: "None Equipped",
        detail: "Cloak, ring, amulet, or wondrous item",
        status: "Empty",
      }

  // Slot 4 (Right 1): Main Hand
  let mainHandSlot: EquipmentSlotCard
  if (primaryMelee) {
    const label = primaryMelee.paired.isPaired
      ? (equippedShield ? `${primaryMelee.paired.singular} (1 of 2)` : primaryMelee.paired.singular)
      : primaryMelee.item.name
    mainHandSlot = {
      slot: "Main Hand",
      icon: primaryMelee.info?.icon ?? "blade",
      item: label,
      detail: primaryMelee.info?.detail ?? "Equipped melee weapon",
      status: "Equipped",
      tooltip: buildItemTooltip(primaryMelee.item),
    }
  } else {
    mainHandSlot = {
      slot: "Main Hand",
      icon: "blade",
      item: "Unarmed",
      detail: "Equip a melee weapon from your Pack",
      status: "Empty",
    }
  }

  // Slot 5 (Right 2): Ranged
  const rangedSlot: EquipmentSlotCard = primaryRanged
    ? {
        slot: "Ranged",
        icon: primaryRanged.info?.icon ?? "bow",
        item: primaryRanged.item.name,
        detail: primaryRanged.info?.detail ?? "Equipped ranged weapon",
        status: "Equipped",
        tooltip: buildItemTooltip(primaryRanged.item),
      }
    : {
        slot: "Ranged",
        icon: "bow",
        item: "None Equipped",
        detail: "Equip a bow, crossbow, or thrown weapon",
        status: "Empty",
      }

  // Slot 6 (Right 3): Accessory 2 (strictly equipped — never pulls unequipped/carried items from the pack)
  const acc2 = equippedAccessories[1]
  const sixthSlot: EquipmentSlotCard = acc2
    ? {
        slot: "Accessory 2",
        icon: "relic",
        item: acc2.name,
        detail: buildItemTooltip(acc2).meta?.filter(m => m !== "Equipped" && !m.startsWith("Slot:")).join(" · ") || "Equipped magic item",
        status: "Equipped",
        tooltip: buildItemTooltip(acc2),
      }
    : {
        slot: "Accessory 2",
        icon: "relic",
        item: "None Equipped",
        detail: "Second cloak, ring, amulet, or wondrous item",
        status: "Empty",
      }

  return [armorSlot, offHandSlot, accessorySlot, mainHandSlot, rangedSlot, sixthSlot]
}

function buildWeaponMasteryDetails(character: Character): WeaponMasteryDetail[] {
  return (character.weaponMasteries ?? []).map(weapon => {
    try {
      const wp = weaponProfile(weapon)
      const mastery = wp.mastery?.name ?? "Mastery"
      const note = MASTERY_EFFECTS[mastery]
        ? MASTERY_EFFECTS[mastery].charAt(0).toUpperCase() + MASTERY_EFFECTS[mastery].slice(1) + "."
        : "2024 SRD Weapon Mastery."
      return { weapon, mastery, note }
    } catch {
      return { weapon, mastery: "Mastery", note: "2024 SRD Weapon Mastery." }
    }
  })
}

function buildSpellGroups(character: Character): SpellGroups | null {
  const spells = character.spells ?? []
  if (spells.length === 0) return null
  const cantrips: SpellDetail[] = []
  const prepared: SpellDetail[] = []
  const freeCast: SpellDetail[] = []

  for (const sp of spells) {
    let srd:
      | {
          level?: number
          school?: { name?: string }
          ritual?: boolean
          casting_time?: string
          range_text?: string
          duration?: string
          verbal?: boolean
          somatic?: boolean
          material?: boolean
          material_specified?: string
          damage_roll?: string
          concentration?: boolean
          desc?: string
        }
      | undefined
    try {
      srd = findSpell2024(sp.name) as typeof srd
    } catch {
      srd = undefined
    }
    const tags: string[] = []
    if (srd?.damage_roll && srd.level === 0) tags.push(srd.damage_roll)
    if (srd?.ritual) tags.push("Ritual")
    if (srd?.casting_time && /reaction/i.test(srd.casting_time)) tags.push("Reaction")
    else if (srd?.casting_time && /bonus/i.test(srd.casting_time)) tags.push("Bonus")
    if (srd?.concentration) tags.push("Conc.")
    if (sp.free) tags.push("1/Long Rest")

    const label = tags.length ? `${sp.name} (${tags.join(", ")})` : sp.name
    const school = srd?.school?.name ?? ""
    const levelLabel =
      srd?.level === 0
        ? `${school ? `${school} ` : ""}Cantrip`
        : srd?.level
          ? `Level ${srd.level}${school ? ` ${school}` : ""}${srd.ritual ? " · Ritual" : ""}`
          : sp.free
            ? "Origin / Free Spell"
            : "Spell"
    const compList = [
      srd?.verbal ? "V" : null,
      srd?.somatic ? "S" : null,
      srd?.material ? "M" : null,
    ].filter(Boolean)
    const castingTime = srd?.casting_time
      ? srd.casting_time.charAt(0).toUpperCase() + srd.casting_time.slice(1)
      : undefined
    const duration = srd?.duration
      ? (srd.concentration ? `Concentration, ${srd.duration}` : srd.duration.charAt(0).toUpperCase() + srd.duration.slice(1))
      : undefined

    const entry: SpellDetail = {
      label,
      name: sp.name,
      levelLabel,
      ...(castingTime ? { castingTime } : {}),
      ...(srd?.range_text ? { range: srd.range_text } : {}),
      ...(duration ? { duration } : {}),
      ...(compList.length ? { components: compList.join(", ") } : {}),
      ...(srd?.desc ? { desc: cleanSrdSummary(srd.desc, 520) } : {}),
    }

    if (sp.free || sp.source === "feat" || sp.source === "species") {
      freeCast.push(entry)
    } else if (srd?.level === 0) {
      cantrips.push(entry)
    } else {
      prepared.push(entry)
    }
  }
  return { cantrips, prepared, freeCast }
}

const CASTING_ABILITY_BY_CLASS: Record<string, Ability> = {
  wizard: "int",
  artificer: "int",
  cleric: "wis",
  druid: "wis",
  ranger: "wis",
  bard: "cha",
  paladin: "cha",
  sorcerer: "cha",
  warlock: "cha",
}

/** Strips markdown formatting and trims long SRD rule text cleanly on a sentence boundary. */
function cleanSrdSummary(raw: string | undefined, maxChars = 230): string {
  if (!raw) return ""
  const plain = raw
    .replace(/\r\n/g, "\n")
    .replace(/^#+\s*/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (plain.length <= maxChars) return plain
  const cut = plain.slice(0, maxChars)
  const lastPeriod = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "))
  if (lastPeriod >= Math.floor(maxChars * 0.45)) {
    let trimmed = cut.slice(0, lastPeriod + 1).trim()
    // Drop a dangling 1-word subheading stub (e.g. "Thaumaturge.") if cut right after it.
    trimmed = trimmed.replace(/\s+[A-Z][A-Za-z'’-]{1,22}\.$/, "")
    return trimmed
  }
  const lastSpace = cut.lastIndexOf(" ")
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trim() + "…"
}

type SrdClassDoc = {
  name?: string
  features?: { name: string; desc?: string; gained_at?: { level: number }[] }[]
}
type SrdSpeciesDoc = {
  name?: string
  traits?: { name: string; desc?: string }[]
}
type SrdFeatDoc = {
  name?: string
  desc?: string
  benefits?: { desc: string }[]
}

function safeFindClass(name: string | undefined): SrdClassDoc | null {
  if (!name) return null
  try {
    return (findClass2024(name) as SrdClassDoc) ?? null
  } catch {
    return null
  }
}

function safeFindSubclass(name: string | undefined): SrdClassDoc | null {
  if (!name) return null
  try {
    return (findSubclass2024(name) as SrdClassDoc) ?? null
  } catch {
    return null
  }
}

function safeFindSpecies(race: string | undefined): SrdSpeciesDoc | null {
  if (!race) return null
  const candidates = [race, ...race.split(/[-/\s]+/).filter(Boolean).reverse()]
  for (const c of candidates) {
    try {
      const doc = findSpecies2024(c) as SrdSpeciesDoc | undefined
      if (doc) return doc
    } catch {
      // try next candidate
    }
  }
  return null
}

function lookupSpeciesTraitDesc(speciesDoc: SrdSpeciesDoc | null, traitName: string, maxChars = 220): string {
  const key = traitName.trim().toLowerCase()
  const direct = speciesDoc?.traits?.find(t => t.name.trim().toLowerCase() === key)
  if (direct?.desc) return cleanSrdSummary(direct.desc, maxChars)
  // Fallback across all 2024 SRD species (handles hybrid ancestries cleanly)
  for (const spName of listSpecies2024()) {
    try {
      const doc = findSpecies2024(spName) as SrdSpeciesDoc
      const found = doc.traits?.find(t => t.name.trim().toLowerCase() === key)
      if (found?.desc) return cleanSrdSummary(found.desc, maxChars)
    } catch {
      // skip
    }
  }
  return ""
}

function lookupFeatDesc(featName: string, maxChars = 260): string {
  try {
    const doc = findFeat2024(featName) as SrdFeatDoc
    const benefitText = (doc.benefits ?? []).map(b => b.desc).filter(Boolean).join(" ")
    return cleanSrdSummary(benefitText || doc.desc, maxChars)
  } catch {
    return ""
  }
}

const SKIP_BOOKKEEPING_TRAITS = new Set(["size", "speed"])

/** Builds rich tabletop Features & Feats cards combining 2024 SRD class/subclass features, feats, species traits, and custom notes. */
function buildFeatureEntries(character: Character, abilityModifiers: Record<Ability, number>): FeatureDetail[] {
  const entries: FeatureDetail[] = []
  const seen = new Set<string>()
  const level = character.level ?? 1

  const pushUnique = (name: string, tag: string, desc: string, fullDesc?: string) => {
    const key = name.trim().toLowerCase().replace(/\s*\([^)]*\)$/, "")
    if (seen.has(key)) return
    seen.add(key)
    entries.push({ name, tag, desc, ...(fullDesc && fullDesc !== desc ? { fullDesc } : {}) })
  }

  // 1. Class & Subclass features gained up to current level
  const clsDoc = safeFindClass(character.characterClass)
  const subDoc = safeFindSubclass(character.subclass)
  const classFeatures = [
    ...(clsDoc?.features ?? []).map(f => ({ feature: f, sourceLabel: `${character.characterClass ?? "Class"}` })),
    ...(subDoc?.features ?? []).map(f => ({ feature: f, sourceLabel: `${character.subclass ?? "Subclass"}` })),
  ]
  for (const { feature, sourceLabel } of classFeatures) {
    const gainedLevels = (feature.gained_at ?? []).map(g => g.level).filter(n => Number.isFinite(n))
    const firstLevel = gainedLevels.length ? Math.min(...gainedLevels) : 99
    if (firstLevel > level) continue
    const lower = feature.name.trim().toLowerCase()
    if (lower.startsWith("core ") || lower === "ability score improvement") continue
    // Weapon Mastery has its own dedicated card when masteries are set
    if (lower === "weapon mastery" && (character.weaponMasteries?.length ?? 0) > 0) continue

    let displayName = feature.name
    let desc = cleanSrdSummary(feature.desc, 240)
    let fullDesc = cleanSrdSummary(feature.desc, 750)
    if (lower === "sneak attack") {
      const dice = `${Math.ceil(level / 2)}d6`
      displayName = `Sneak Attack (${dice})`
      desc = `Once per turn, deal an extra ${dice} damage with a Finesse or Ranged weapon when you have Advantage or an ally is within 5 ft of the target.`
    } else if (lower === "spellcasting") {
      const castAb = CASTING_ABILITY_BY_CLASS[(character.characterClass ?? "").trim().toLowerCase()]
      if (castAb) {
        const atk = abilityModifiers[castAb] + character.proficiencyBonus
        const dc = 8 + atk
        displayName = `Spellcasting (${castAb.toUpperCase()})`
        const slotSummary = (character.resources ?? [])
          .filter(r => /spell slot/i.test(r.name))
          .map(r => `${r.max} ${r.name.replace(/spell slots\s*/i, "").replace(/[()]/g, "").trim()} slots`)
          .join(", ")
        desc = `Spell Attack ${fmtSigned(atk)} · Save DC ${dc}${slotSummary ? ` · ${slotSummary} (Long Rest)` : ""}.`
        fullDesc = `${desc} ${cleanSrdSummary(feature.desc, 480)}`.trim()
      }
    }
    pushUnique(displayName, `${sourceLabel} ${firstLevel}`, desc, fullDesc)
  }

  // 2. Origin Feat & Feats (with 2024 SRD benefit descriptions)
  const freeSpells = (character.spells ?? []).filter(sp => sp.free).map(sp => sp.name)
  const addFeat = (featName: string, tag: string) => {
    let desc = lookupFeatDesc(featName, 260)
    let fullDesc = lookupFeatDesc(featName, 750)
    if (/^magic initiate/i.test(featName) && freeSpells.length) {
      const lead = `Free 1/Long Rest cast of ${freeSpells.join(", ")} without spending a spell slot.`
      desc = cleanSrdSummary(`${lead} ${desc}`, 250)
      fullDesc = `${lead} ${fullDesc}`.trim()
    }
    pushUnique(featName, tag, desc || "Character feat.", fullDesc || undefined)
  }

  if (character.backgroundFeat) {
    addFeat(character.backgroundFeat, character.background ? `${character.background} Feat` : "Origin Feat")
  }
  for (const feat of character.feats ?? []) {
    addFeat(feat, "Feat")
  }
  const describeTraitBonuses = (trait: NonNullable<Character["traits"]>[number]): string => {
    const parts: string[] = []
    if (trait.acBonus) parts.push(`${fmtSigned(trait.acBonus)} AC`)
    if (trait.attackBonus) parts.push(`${fmtSigned(trait.attackBonus)} attack`)
    if (trait.damageBonus) parts.push(`${fmtSigned(trait.damageBonus)} damage`)
    if (trait.savingThrowBonus) parts.push(`${fmtSigned(trait.savingThrowBonus)} saves`)
    if (trait.abilityCheckBonus) parts.push(`${fmtSigned(trait.abilityCheckBonus)} checks`)
    if (trait.resistances?.length) parts.push(`Resistance: ${trait.resistances.join(", ")}`)
    return parts.join(" · ")
  }

  for (const trait of character.traits ?? []) {
    if (trait.source === "feat") {
      const tag = character.race ? `${character.race} Feat` : "Feat"
      const desc = lookupFeatDesc(trait.name, 260) || describeTraitBonuses(trait)
      const fullDesc = lookupFeatDesc(trait.name, 750) || desc
      pushUnique(trait.name, tag, desc || "Character feat.", fullDesc || undefined)
    }
  }

  // 3. Species Traits (skipping Size/Speed bookkeeping) & other traits
  const speciesDoc = safeFindSpecies(character.race)
  for (const trait of character.traits ?? []) {
    if (trait.source === "feat") continue
    if (trait.source === "species" && SKIP_BOOKKEEPING_TRAITS.has(trait.name.trim().toLowerCase())) continue
    const desc =
      (trait.source === "species" ? lookupSpeciesTraitDesc(speciesDoc, trait.name, 220) : "") ||
      lookupFeatDesc(trait.name, 260) ||
      describeTraitBonuses(trait)
    const fullDesc =
      (trait.source === "species" ? lookupSpeciesTraitDesc(speciesDoc, trait.name, 700) : "") ||
      lookupFeatDesc(trait.name, 700) ||
      desc
    const tag =
      trait.source === "species"
        ? character.race || "Species"
        : trait.source
          ? trait.source.charAt(0).toUpperCase() + trait.source.slice(1)
          : "Trait"
    pushUnique(trait.name, tag, desc, fullDesc || undefined)
  }

  return entries
}

function buildACNote(character: Character, dexMod: number): string {
  const armor = (character.inventory ?? []).find(
    it => it.equipped && (it.slot === "armor" || /\b(armor|mail|shirt|plate|breastplate|hide|leather|padded)\b/i.test(it.name)),
  )
  const shield = (character.inventory ?? []).find(it => it.equipped && (it.slot === "shield" || /\bshield\b/i.test(it.name)))
  const parts: string[] = []
  if (armor) {
    parts.push(armor.name)
  } else if (character.ac === 10 + dexMod) {
    parts.push(`Unarmored (10 + DEX ${fmtSigned(dexMod)})`)
  } else {
    parts.push(`Unarmored (Base AC ${character.ac})`)
  }
  if (shield) parts.push(`${shield.name} (+2)`)
  const extraBonus = character.effectiveAC() - character.ac - (shield?.acBonus ?? 0)
  if (extraBonus !== 0) parts.push(`Bonuses ${fmtSigned(extraBonus)} AC`)
  return parts.join(" · ")
}

/**
 * Fast fingerprint of the active campaign + its party character files + portrait manifest & active image files.
 * Used by `ui_get_party_sheet({ sinceHash })` so live polling costs <1 ms when nothing changed.
 */
export function computePartySheetHash(): string {
  const h = crypto.createHash("sha1")
  const activePointerFile = path.join(dataDir, "active-campaign.json")
  h.update("ptr:").update(statToken(activePointerFile))

  const activeName = getActiveName()
  if (!activeName) {
    h.update("|none")
    return h.digest("hex").slice(0, 16)
  }

  const campaignFile = path.join(dataDir, "campaigns", `${slugifyCampaign(activeName)}.json`)
  h.update("|camp:").update(activeName).update(":").update(statToken(campaignFile))
  h.update("|enc:").update(statToken(encounterSnapshotFile(activeName)))

  const portraitsDir = portraitsDirForCampaign(activeName)
  h.update("|pm:").update(statToken(path.join(portraitsDir, "manifest.json")))
  const manifest = readPortraitManifest(portraitsDir)

  try {
    const raw = JSON.parse(fs.readFileSync(campaignFile, "utf8")) as { partyMembers?: string[] }
    const members = Array.isArray(raw.partyMembers) ? raw.partyMembers : []
    for (const member of members) {
      try {
        const charFile = path.join(dataDir, "characters", `${slugifyCharacter(member)}.json`)
        h.update("|char:").update(member).update(":").update(statToken(charFile))
      } catch {
        h.update("|char-invalid:").update(String(member))
      }
      const pFiles = resolvePortraitFiles(activeName, member, manifest)
      if (pFiles.upperPath) h.update("|pu:").update(pFiles.upperRel ?? "").update(":").update(statToken(pFiles.upperPath))
      if (pFiles.fullbodyPath) h.update("|pf:").update(pFiles.fullbodyRel ?? "").update(":").update(statToken(pFiles.fullbodyPath))
    }
  } catch {
    h.update("|camp-unreadable")
  }

  return h.digest("hex").slice(0, 16)
}

function buildPartyCharacter(
  character: Character,
  campaignName: string,
  manifest: PortraitManifest | null,
): PartySheetCharacter {
  const rawSheet = characterView(character)
  // Keep a companion's private subjective journal and directional bonds out of the player-facing Party Sheet payload.
  const sheet = rawSheet.persona
    ? { ...rawSheet, persona: { ...rawSheet.persona, journal: undefined, bonds: undefined } }
    : rawSheet
  const effectiveScores = character.effectiveAbilityScores()
  const abilityModifiers = Object.fromEntries(
    ABILITIES.map(ab => [ab, abilityModifier(effectiveScores[ab])]),
  ) as Record<Ability, number>

  const saveBonus = character.equipmentSavingThrowBonus() - character.exhaustionPenalty()
  const checkBonus = character.equipmentAbilityCheckBonus() - character.exhaustionPenalty()

  const savingThrows = Object.fromEntries(
    ABILITIES.map(ab => {
      const proficient = character.savingThrowProficiencies?.includes(ab) ?? false
      const modifier = abilityModifiers[ab] + (proficient ? character.proficiencyBonus : 0) + saveBonus
      return [ab, { modifier, proficient }]
    }),
  ) as Record<Ability, { modifier: number; proficient: boolean }>

  const skills = SKILLS.map(s => {
    const proficient = hasSkill(character.proficiencies, s.name)
    const expertise = hasSkill(character.expertise, s.name)
    const modifier =
      abilityModifiers[s.ability] +
      (proficient || expertise ? character.proficiencyBonus : 0) +
      (expertise ? character.proficiencyBonus : 0) +
      checkBonus
    return { name: s.name, ability: s.ability, modifier, proficient, expertise }
  })

  const perception = skills.find(s => s.name === "Perception")!
  const passivePerception = 10 + perception.modifier

  const hasAlert =
    [...(character.feats ?? []), character.backgroundFeat].some(f => typeof f === "string" && /^(feat:\s*)?alert$/i.test(f.trim())) ||
    (character.traits ?? []).some(t => /^(feat:\s*)?alert$/i.test(t.name.trim()))
  const initiative = initiativeModifier(character)
  const equipCheckBonus = character.equipmentAbilityCheckBonus()
  const exhPenalty = character.exhaustionPenalty()
  const initiativeNoteParts = [
    `DEX ${fmtSigned(abilityModifiers.dex)}`,
    ...(hasAlert ? [`Alert +${character.proficiencyBonus}`] : []),
    ...(equipCheckBonus !== 0 ? [`Bonus ${fmtSigned(equipCheckBonus)}`] : []),
    ...(exhPenalty > 0 ? [`Exhaustion -${exhPenalty}`] : []),
  ]
  const initiativeNote = initiativeNoteParts.join(" · ")

  let hitDieSize = 8
  try {
    hitDieSize = resolveHitDieSize(character)
  } catch {
    hitDieSize = 8
  }
  const level = character.level ?? 1
  const hitDie = `${level}d${hitDieSize}`
  const acNote = buildACNote(character, abilityModifiers.dex)

  const xpCurrentLevelFloor = xpThresholdForLevel(level)
  const xpNextLevel = level < 20 ? xpThresholdForLevel(level + 1) : null
  const xpProgressPct =
    xpNextLevel === null
      ? 100
      : Math.min(100, Math.max(0, Math.round(((character.xp - xpCurrentLevelFloor) / Math.max(1, xpNextLevel - xpCurrentLevelFloor)) * 100)))

  const pFiles = resolvePortraitFiles(campaignName, character.name, manifest)
  const portraitHash =
    pFiles.upperPath || pFiles.fullbodyPath
      ? crypto
          .createHash("sha1")
          .update(`v${pFiles.activeVersion ?? 0}|u:${pFiles.upperRel ?? ""}:${pFiles.upperPath ? statToken(pFiles.upperPath) : ""}|f:${pFiles.fullbodyRel ?? ""}:${pFiles.fullbodyPath ? statToken(pFiles.fullbodyPath) : ""}`)
          .digest("hex")
          .slice(0, 12)
      : null

  return {
    sheet,
    effectiveScores,
    abilityModifiers,
    savingThrows,
    skills,
    passivePerception,
    initiative,
    initiativeNote,
    hitDie,
    acNote,
    equipmentSlots: deriveEquipmentSlots(character),
    itemTooltips: Object.fromEntries((character.inventory ?? []).map(it => [it.name, buildItemTooltip(it)])),
    weaponMasteryDetails: buildWeaponMasteryDetails(character),
    spellGroups: buildSpellGroups(character),
    features: buildFeatureEntries(character, abilityModifiers),
    xpCurrentLevelFloor,
    xpNextLevel,
    xpProgressPct,
    readyToLevel: character.canLevelUp(),
    portrait: {
      hasUpper: pFiles.upperPath !== null,
      hasFullbody: pFiles.fullbodyPath !== null,
      activeVersion: pFiles.activeVersion,
      portraitHash,
      ...(pFiles.equipmentSnapshot ? { equipmentSnapshot: pFiles.equipmentSnapshot } : {}),
      ...(pFiles.notes ? { notes: pFiles.notes } : {}),
    },
  }
}

/**
 * Builds the secret-free Party Sheet payload for the active campaign.
 * When `sinceHash` matches the current disk fingerprint, returns `{ hasCampaign, unchanged: true, hash }`.
 */
export function buildPartySheetPayload(options: { sinceHash?: string } = {}): PartySheetPayload {
  const hash = computePartySheetHash()
  if (options.sinceHash && options.sinceHash === hash) {
    return { hasCampaign: campaignExists(), unchanged: true, hash }
  }
  if (!campaignExists()) {
    return {
      hasCampaign: false,
      hash,
      message: "No active campaign yet. Start one with start_campaign or switch_campaign.",
    }
  }

  const campaign = loadCampaign()
  const { resolved, skipped } = resolvePartyCharacters(campaign.partyMembers)
  const manifest = readPortraitManifest(portraitsDirForCampaign(campaign.name))
  const inCombat = fs.existsSync(encounterSnapshotFile(campaign.name))
  const armory = buildPartyArmory(resolved.map(r => r.character), inCombat)

  return {
    hasCampaign: true,
    hash,
    campaign: {
      name: campaign.name,
      setting: campaign.setting ?? null,
      stakes: campaign.stakes ?? null,
      currentSummary: campaign.currentSummary,
      chaos: campaign.chaos ?? DEFAULT_CHAOS,
      worldClock: campaign.worldClock ? worldClockView(campaign.worldClock) : null,
      activeQuests: campaign.quests
        .filter(q => q.status === "active")
        .map(q => ({
          name: q.name,
          ...(q.escalationStages && q.escalationStage
            ? { escalation: `${q.escalationStage}/${q.escalationStages.length}` }
            : {}),
          ...(q.progress ? { progress: q.progress } : {}),
        })),
    },
    party: resolved.map(({ character }) => buildPartyCharacter(character, campaign.name, manifest)),
    armory,
    ...(skipped.length > 0 ? { skipped } : {}),
  }
}

const PORTRAIT_IMAGE_EXT_RE = /\.(?:jpe?g|png|webp)$/i
const MAX_UPLOAD_PORTRAIT_BYTES = 1_500_000

/** Loads a single character's active portrait (or a specific gallery `relativePath` inside portraits/) as a data URI for the Party Sheet MCP App. */
export function loadCharacterPortrait(
  characterName: string,
  variant: "upper" | "fullbody",
  relativePath?: string,
): CharacterPortraitResult {
  if (!campaignExists()) {
    throw new Error("No active campaign.")
  }
  const campaign = loadCampaign()
  const portraitsDir = portraitsDirForCampaign(campaign.name)
  const manifest = readPortraitManifest(portraitsDir)
  const resolved = resolvePortraitFiles(campaign.name, characterName, manifest)

  let filePath: string | null = null
  if (relativePath) {
    if (!PORTRAIT_IMAGE_EXT_RE.test(relativePath)) {
      throw new Error(`Unsupported portrait image type: "${relativePath}".`)
    }
    const candidate = resolveSafeInside(portraitsDir, relativePath)
    if (!candidate || !fs.existsSync(candidate)) {
      throw new Error(`Portrait image "${relativePath}" not found for "${characterName}".`)
    }
    filePath = candidate
  } else {
    filePath = variant === "upper" ? resolved.upperPath : resolved.fullbodyPath
  }
  if (!filePath) {
    throw new Error(`No ${variant} portrait found for "${characterName}" in campaign "${campaign.name}".`)
  }
  const mimeType = mimeForImagePath(filePath)
  const dataUri = `data:${mimeType};base64,${fs.readFileSync(filePath).toString("base64")}`
  return {
    characterName,
    variant,
    version: resolved.activeVersion ?? 1,
    mimeType,
    dataUri,
    ...(resolved.equipmentSnapshot ? { equipmentSnapshot: resolved.equipmentSnapshot } : {}),
    ...(resolved.notes ? { notes: resolved.notes } : {}),
  }
}

function walkPortraitImages(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkPortraitImages(full, out)
    else if (entry.isFile() && PORTRAIT_IMAGE_EXT_RE.test(entry.name)) out.push(full)
  }
}

function classifyPortraitFile(
  relPath: string,
  charKey: string,
  manifestEntry: PortraitManifestCharacter | undefined,
): { label: string; group: string; variantHint: "upper" | "fullbody" | "any"; version?: number; equipmentSnapshot?: string[]; notes?: string } {
  const norm = relPath.replace(/\\/g, "/")
  const base = path.posix.basename(norm, path.posix.extname(norm))
  const lower = norm.toLowerCase()
  const verMatch = new RegExp(`^${charKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/v(\\d+)/([^/]+)$`, "i").exec(norm)
  if (verMatch) {
    const vNum = Number.parseInt(verMatch[1], 10)
    const verMeta = manifestEntry?.versions?.find(v => v.version === vNum)
    const isFull = /fullbody|full[-_ ]?body/i.test(base)
    const isUpper = /upper|portrait|head/i.test(base)
    return {
      label: isFull ? `v${vNum} · Full Body` : isUpper ? `v${vNum} · Upper Portrait` : `v${vNum} · ${base}`,
      group: `v${vNum}`,
      variantHint: isFull ? "fullbody" : isUpper ? "upper" : "any",
      version: vNum,
      ...(verMeta?.equipmentSnapshot ? { equipmentSnapshot: verMeta.equipmentSnapshot } : {}),
      ...(verMeta?.notes ? { notes: verMeta.notes } : {}),
    }
  }
  if (/\/reference\//i.test(lower)) {
    return { label: `Reference · ${base}`, group: "Reference", variantHint: "upper" }
  }
  if (/\/custom\//i.test(lower)) {
    const isFull = /fullbody|full[-_ ]?body/i.test(base)
    const isUpper = /upper/i.test(base)
    return {
      label: `Custom · ${base.replace(/^(?:upper|fullbody)-\d+-?/i, "") || base}`,
      group: "Custom",
      variantHint: isFull ? "fullbody" : isUpper ? "upper" : "any",
    }
  }
  const isFull = /fullbody|full[-_ ]?body/i.test(base)
  const isUpper = /upper|portrait|head/i.test(base)
  return {
    label: base,
    group: "Folder",
    variantHint: isFull ? "fullbody" : isUpper ? "upper" : "any",
  }
}

/** Lists every available portrait image for a character in the active campaign's portraits/ folder. */
export function listCharacterPortraits(characterName: string): CharacterPortraitGalleryResult {
  if (!campaignExists()) throw new Error("No active campaign.")
  const campaign = loadCampaign()
  const portraitsDir = portraitsDirForCampaign(campaign.name)
  const manifest = readPortraitManifest(portraitsDir)
  const matched = findPortraitEntry(manifest, characterName)
  const charSlug = matched?.key ?? toKebabSlug(characterName)
  const resolved = resolvePortraitFiles(campaign.name, characterName, manifest)

  const foundPaths = new Set<string>()
  const charDir = resolveSafeInside(portraitsDir, charSlug)
  if (charDir) {
    const walked: string[] = []
    walkPortraitImages(charDir, walked)
    for (const full of walked) foundPaths.add(toPosixRel(portraitsDir, full))
  }
  // Also include any manifest-referenced files for this character (even outside charSlug if safely inside portraitsDir)
  if (matched?.entry) {
    const candidates = [
      matched.entry.activeUpper,
      matched.entry.activeFullbody,
      ...(matched.entry.versions ?? []).flatMap(v => [v.upper, v.fullbody]),
    ]
    for (const rel of candidates) {
      if (!rel || !PORTRAIT_IMAGE_EXT_RE.test(rel)) continue
      const safe = resolveSafeInside(portraitsDir, rel)
      if (safe && fs.existsSync(safe)) foundPaths.add(toPosixRel(portraitsDir, safe))
    }
  }

  const items: PortraitGalleryItem[] = [...foundPaths]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map(rel => {
      const full = resolveSafeInside(portraitsDir, rel)!
      const sizeBytes = fs.statSync(full).size
      const meta = classifyPortraitFile(rel, charSlug, matched?.entry)
      return {
        relativePath: rel,
        label: meta.label,
        group: meta.group,
        variantHint: meta.variantHint,
        ...(meta.version !== undefined ? { version: meta.version } : {}),
        isActiveUpper: resolved.upperRel === rel,
        isActiveFullbody: resolved.fullbodyRel === rel,
        sizeBytes,
        ...(meta.equipmentSnapshot ? { equipmentSnapshot: meta.equipmentSnapshot } : {}),
        ...(meta.notes ? { notes: meta.notes } : {}),
      }
    })

  return {
    campaignName: campaign.name,
    characterName,
    characterSlug: charSlug,
    folderHint: `campaigns/${toKebabSlug(campaign.name)}/portraits/${charSlug}/`,
    activeVersion: resolved.activeVersion,
    activeUpper: resolved.upperRel,
    activeFullbody: resolved.fullbodyRel,
    items,
  }
}

/**
 * Switches a character's active upper or full-body portrait in manifest.json (without overwriting or deleting any existing v<N> files),
 * or saves a newly uploaded image append-only under <character>/custom/ and activates it.
 */
export function setCharacterPortrait(input: SetCharacterPortraitInput): {
  line: string
  characterName: string
  variant: "upper" | "fullbody"
  selectedPath: string
  activeVersion: number | null
  activeUpper: string | null
  activeFullbody: string | null
} {
  if (!campaignExists()) throw new Error("No active campaign.")
  const campaign = loadCampaign()
  const portraitsDir = portraitsDirForCampaign(campaign.name)
  fs.mkdirSync(portraitsDir, { recursive: true })
  const manifestPath = path.join(portraitsDir, "manifest.json")
  const manifest: PortraitManifest = readPortraitManifest(portraitsDir) ?? {
    campaign: campaign.name,
    characters: {},
  }
  manifest.characters ??= {}
  const matched = findPortraitEntry(manifest, input.characterName)
  const charKey = matched?.key ?? toKebabSlug(input.characterName)
  const entry: PortraitManifestCharacter = matched?.entry ?? {
    name: input.characterName,
    activeVersion: 1,
    versions: [],
  }
  manifest.characters[charKey] = entry

  let selectedRel = ""

  if (input.uploadDataUri) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(input.uploadDataUri.trim())
    if (!m) throw new Error("Invalid image data URI (expected JPEG, PNG, or WebP base64).")
    const ext = m[1].toLowerCase() === "png" ? "png" : m[1].toLowerCase() === "webp" ? "webp" : "jpg"
    const buf = Buffer.from(m[2].replace(/\s+/g, ""), "base64")
    if (buf.length === 0 || buf.length > MAX_UPLOAD_PORTRAIT_BYTES) {
      throw new Error(`Uploaded image must be between 1 byte and ${Math.round(MAX_UPLOAD_PORTRAIT_BYTES / 1024)} KB (got ${Math.round(buf.length / 1024)} KB).`)
    }
    const cleanBase = input.fileName
      ? path
          .basename(input.fileName, path.extname(input.fileName))
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 28)
      : ""
    const filename = `${input.variant}-${Date.now()}${cleanBase ? `-${cleanBase}` : ""}.${ext}`
    const rel = `${charKey}/custom/${filename}`
    const target = resolveSafeInside(portraitsDir, rel)
    if (!target) throw new Error("Invalid portrait destination path.")
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, buf)
    selectedRel = rel
    if (input.variant === "upper") entry.activeUpper = rel
    else entry.activeFullbody = rel
  } else if (input.version !== undefined) {
    const vNum = input.version
    const ver = entry.versions?.find(v => v.version === vNum)
    const upperRel = ver?.upper ?? `${charKey}/v${vNum}/upper.jpg`
    const fullRel = ver?.fullbody ?? `${charKey}/v${vNum}/fullbody.jpg`
    const chosenRel = input.variant === "upper" ? upperRel : fullRel
    const target = resolveSafeInside(portraitsDir, chosenRel)
    if (!target || !fs.existsSync(target)) {
      throw new Error(`Portrait version v${vNum} (${input.variant}) not found for "${input.characterName}".`)
    }
    entry.activeVersion = vNum
    delete entry.activeUpper
    delete entry.activeFullbody
    selectedRel = toPosixRel(portraitsDir, target)
  } else if (input.relativePath) {
    if (!PORTRAIT_IMAGE_EXT_RE.test(input.relativePath)) {
      throw new Error(`Unsupported portrait image type: "${input.relativePath}".`)
    }
    const target = resolveSafeInside(portraitsDir, input.relativePath)
    if (!target || !fs.existsSync(target)) {
      throw new Error(`Portrait image "${input.relativePath}" not found.`)
    }
    selectedRel = toPosixRel(portraitsDir, target)
    if (input.variant === "upper") entry.activeUpper = selectedRel
    else entry.activeFullbody = selectedRel

    // If this matches a standard version path and the other slot also resolves to that same version, keep activeVersion in sync cleanly
    const verHit = (entry.versions ?? []).find(v =>
      input.variant === "upper" ? v.upper === selectedRel : v.fullbody === selectedRel,
    )
    if (verHit) {
      const otherResolved = resolvePortraitFiles(campaign.name, input.characterName, manifest)
      const otherExpected = input.variant === "upper" ? verHit.fullbody : verHit.upper
      const otherActual = input.variant === "upper" ? otherResolved.fullbodyRel : otherResolved.upperRel
      if (otherExpected && otherActual === otherExpected) {
        entry.activeVersion = verHit.version
        delete entry.activeUpper
        delete entry.activeFullbody
      }
    }
  } else {
    throw new Error("Pass relativePath, version, or uploadDataUri to switch portrait.")
  }

  atomicWriteFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  const finalResolved = resolvePortraitFiles(campaign.name, input.characterName, manifest)
  const slotLabel = input.variant === "upper" ? "upper portrait" : "full-body portrait"
  return {
    line: `Updated ${input.characterName}'s ${slotLabel} → ${selectedRel}`,
    characterName: input.characterName,
    variant: input.variant,
    selectedPath: selectedRel,
    activeVersion: finalResolved.activeVersion,
    activeUpper: finalResolved.upperRel,
    activeFullbody: finalResolved.fullbodyRel,
  }
}
