/**
 * Live Party Sheet service backing the `ui://dnd/party` MCP App side pane.
 * Reads the active campaign (secret-free), resolved party characters, Harptos worldClock,
 * and optional versioned campaign portraits from `<campaignsDir>/<kebab-slug>/portraits/`.
 * Computes a fast stat-based fingerprint so the open side pane can auto-refresh with near-zero
 * overhead whenever any tool writes updated time, HP, resources, gold, items, or portraits.
 *
 * No MCP/transport imports.
 */

import crypto from "crypto"
import fs from "fs"
import path from "path"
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
} from "./character.js"
import { resolvePartyCharacters } from "./party.js"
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
  versions?: PortraitVersionEntry[]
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

function resolvePortraitFiles(
  campaignName: string,
  characterName: string,
  manifest: PortraitManifest | null,
): {
  upperPath: string | null
  fullbodyPath: string | null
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
    const upperRel = ver?.upper ?? `${matched.key}/v${activeVerNum}/upper.jpg`
    const fullRel = ver?.fullbody ?? `${matched.key}/v${activeVerNum}/fullbody.jpg`
    const upperCandidate = resolveSafeInside(portraitsDir, upperRel)
    const fullCandidate = resolveSafeInside(portraitsDir, fullRel)
    const upperPath = upperCandidate && fs.existsSync(upperCandidate) ? upperCandidate : null
    const fullbodyPath = fullCandidate && fs.existsSync(fullCandidate) ? fullCandidate : null
    return {
      upperPath,
      fullbodyPath,
      activeVersion: upperPath || fullbodyPath ? activeVerNum : null,
      equipmentSnapshot: ver?.equipmentSnapshot,
      notes: ver?.notes,
    }
  }
  // Fallback: check `<kebab>/v1/{upper,fullbody}.jpg` if manifest isn't present yet.
  const kebab = toKebabSlug(characterName)
  const upperFallback = resolveSafeInside(portraitsDir, `${kebab}/v1/upper.jpg`)
  const fullFallback = resolveSafeInside(portraitsDir, `${kebab}/v1/fullbody.jpg`)
  const upperPath = upperFallback && fs.existsSync(upperFallback) ? upperFallback : null
  const fullbodyPath = fullFallback && fs.existsSync(fullFallback) ? fullFallback : null
  return {
    upperPath,
    fullbodyPath,
    activeVersion: upperPath || fullbodyPath ? 1 : null,
  }
}

function mimeForImagePath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".webp") return "image/webp"
  return "image/jpeg"
}

/**
 * Fast fingerprint of the active campaign + its party character files + portrait manifest.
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

  // Peek partyMembers quickly from campaign file if present so every member's JSON stat is hashed.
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
    }
  } catch {
    h.update("|camp-unreadable")
  }

  const portraitsDir = portraitsDirForCampaign(activeName)
  h.update("|pm:").update(statToken(path.join(portraitsDir, "manifest.json")))
  return h.digest("hex").slice(0, 16)
}

function buildPartyCharacter(
  character: Character,
  campaignName: string,
  manifest: PortraitManifest | null,
): PartySheetCharacter {
  const sheet = characterView(character)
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

  const level = character.level ?? 1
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
          .update(`v${pFiles.activeVersion ?? 0}|u:${pFiles.upperPath ? statToken(pFiles.upperPath) : ""}|f:${pFiles.fullbodyPath ? statToken(pFiles.fullbodyPath) : ""}`)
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
    ...(skipped.length > 0 ? { skipped } : {}),
  }
}

/** Loads a single character's active portrait image as a data URI for the Party Sheet MCP App. */
export function loadCharacterPortrait(
  characterName: string,
  variant: "upper" | "fullbody",
): CharacterPortraitResult {
  if (!campaignExists()) {
    throw new Error("No active campaign.")
  }
  const campaign = loadCampaign()
  const manifest = readPortraitManifest(portraitsDirForCampaign(campaign.name))
  const resolved = resolvePortraitFiles(campaign.name, characterName, manifest)
  const filePath = variant === "upper" ? resolved.upperPath : resolved.fullbodyPath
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
