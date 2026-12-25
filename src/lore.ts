/** Read-only lookups against the hand-authored narrative content library (see lore/). No MCP/transport imports, no network access. */

import path from "path"
import { readJson } from "./atomicWrite.js"
import { fileURLToPath } from "url"
import { fuzzyMatch } from "./fuzzyMatch.js"
import { byName, readHomebrew } from "./srd.js"
import type { CampaignTone } from "./campaignTone.js"

const loreDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../lore",
)

export interface LoreNPC {
  name: string
  description: string
  disposition: string
  /** What they openly want (set for every BBEG's minion). */
  motive?: string
  /** An SRD monster index (see srd.ts) to use if this NPC ever needs mechanical stats. */
  statBlock?: string
  /** A MacGuffin-table mood, so a tone's campaigns meet the entries that fit it. */
  mood?: string
  /** lore/content-topics.json ids, for lines and veils. */
  topics?: string[]
}

export interface LoreLocation {
  name: string
  description: string
  notes?: string
  mood?: string
  topics?: string[]
}

export interface LoreQuestHook {
  name: string
  description: string
  notes?: string
  mood?: string
  topics?: string[]
}

export interface LoreBBEG {
  name: string
  /** Public-facing reputation -- what the party learns before the truth comes out. */
  description: string
  /**
   * For archetype "villain" (the default), this is a personality. For
   * "calamity", there is no personality to describe -- this instead
   * describes its nature (what it does, not who it is).
   */
  disposition: string
  /** An SRD monster index (see srd.ts) for its mechanical/combat form. */
  statBlock?: string
  /** What it openly wants and can be seen pursuing -- never the trueGoal. */
  motive?: string
  /** The real scheme behind the public-facing description -- GM-facing, not player-facing. */
  trueGoal: string
  /** Name of a LoreQuestHook that introduces this BBEG's plot. */
  hook: string
  /** Names of LoreNPC entries acting as lieutenants. Typically empty for archetype "calamity" -- escalation stages carry that weight instead. */
  minions: string[]
  /** Names of LoreLocation entries tied to this BBEG (lair, stronghold, etc.). */
  tiedLocations: string[]
  /** Ordered stages describing how the plot advances if left unchecked. */
  escalation: string[]
  /** Defaults to "villain" -- a schemer with lieutenants. "calamity" is an impersonal force with no lieutenants to negotiate with. */
  archetype?: "villain" | "calamity"
  /** One of CAMPAIGN_TONES (campaignTone.js): start_campaign rolls this BBEG only for a seed of the same tone. */
  tone?: CampaignTone
  /** DM-only truths about this villain wherever it is played (not tied to one seed), each with three clues the party can find. */
  secrets?: LoreSecret[]
}

/** A campaign secret as hand-authored lore: the truth, plus exactly three concrete clues to it. */
export interface LoreSecret {
  text: string
  clues: string[]
}

const categories = new Map<string, unknown[]>()
/** Parsed once per process (the files are committed, never written at runtime); callers get their own copy to mutate. */
function readCategory<T>(fileName: string): T[] {
  if (!categories.has(fileName)) categories.set(fileName, readJson<unknown[]>(path.join(loreDir, fileName)))
  return structuredClone(categories.get(fileName)) as T[]
}

function findByName<T extends { name: string }>(
  items: T[],
  name: string,
  category: string,
): T {
  const normalized = name.trim().toLowerCase()
  const exact = items.find(item => item.name.toLowerCase() === normalized)
  if (exact) {
    return exact
  }

  const fuzzyName = fuzzyMatch(normalized, items.map(item => item.name))
  const fuzzyResult = fuzzyName ? items.find(item => item.name === fuzzyName) : undefined
  if (!fuzzyResult) {
    throw new Error(`Lore ${category} "${name}" not found`)
  }
  return fuzzyResult
}

export function listNPCs(): LoreNPC[] {
  return readCategory<LoreNPC>("npcs.json")
}

export function findNPC(name: string): LoreNPC {
  return findByName(listNPCs(), name, "NPC")
}

export function listLocations(): LoreLocation[] {
  return readCategory<LoreLocation>("locations.json")
}

export function findLocation(name: string): LoreLocation {
  return findByName(listLocations(), name, "location")
}

export function listQuestHooks(): LoreQuestHook[] {
  return readCategory<LoreQuestHook>("quests.json")
}

export function findQuestHook(name: string): LoreQuestHook {
  return findByName(listQuestHooks(), name, "quest hook")
}

export function listBBEGs(): LoreBBEG[] {
  return readCategory<LoreBBEG>("bbegs.json")
}

export interface LoreGlossaryEntry {
  name: string
  description: string
  source?: string
}

export function listGlossary(): LoreGlossaryEntry[] {
  return readHomebrew<LoreGlossaryEntry>("glossary").sort(byName)
}

export function findGlossary(name: string): LoreGlossaryEntry {
  return findByName(listGlossary(), name, "glossary entry")
}

export function findBBEG(name: string): LoreBBEG {
  return findByName(listBBEGs(), name, "BBEG")
}
