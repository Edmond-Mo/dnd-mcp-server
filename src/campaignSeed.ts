/** Read-only lookup and composition of the hand-authored campaign premise gallery (see campaign-seeds.json). No MCP/transport imports, no network access. */

import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"
import { pickDistinct, uniformPick, type Rng } from "./dice.js"
import { isDefeatedNPC, type CampaignArc, type CampaignOptions, type NPC, type Quest } from "./campaign.js"
import { findBBEG, findLocation, findNPC, findQuestHook, listBBEGs, type LoreBBEG, type LoreSecret } from "./lore.js"
import { findMonster } from "./srd.js"
import { fuzzyMatch } from "./fuzzyMatch.js"
import { CAMPAIGN_TONES, type CampaignTone } from "./campaignTone.js"
import { keepFor, type Pick, type RecentPicks } from "./recentPicks.js"
import { mcguffinTables } from "./mcguffin.js"
import { byMood } from "./encounterClock.js"
import { withinLimits, type TopicLimits } from "./topics.js"

export { CAMPAIGN_TONES, type CampaignTone }

const seedFile = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../campaign-seeds.json",
)

interface CampaignSeed {
  id: string
  teaser: string
  currentSummary: string
  /** Names of LoreLocation entries the campaign starts in, before any of the BBEG's own tied locations. */
  startingLocations: string[]
  /** The LoreBBEG this seed was written around: always in the villain roll, alongside villainPool's (see seedVillains). */
  bbeg: string
  /** Exact bbegs.json names besides the default that the seed's text also fits. Missing: every villain of the seed's tone that fits it. */
  villainPool?: string[]
  /** The seed's text is its default villain's own scheme: only that villain is rolled. */
  fixedVillain?: boolean
  /** One of CAMPAIGN_TONES: picks which villains fit and which complication moods are rolled. */
  tone?: CampaignTone
  /** Ways the player's character might be involved (a patron, a debt, kin, a bounty), each an offer, not a fact: one is rolled into the quest notes. */
  pcHooks: string[]
  /** Scene-sized events that could open session one, none assuming a hook: one is rolled into the first log entry. */
  incitingIncidents: string[]
  /** DM-only truths about the setting, true whatever villain is rolled (a villain's own truths live on its bbegs.json entry), each with three clues. */
  settingSecrets: LoreSecret[]
  /** Two or three leads toward different places or people. Go into the quest notes. */
  openingLeads: string[]
  /** Suggested character levels for one PC, start to finish. Goes into the quest notes. */
  levelRange: [number, number]
  /** SRD monster types that wander the setting: with the villain's and lieutenants' own types, the campaign's wanderers. */
  wanderTypes?: string[]
  /** An optional ally the DM can field beside a solo PC; seeded as a friendly NPC. statBlock is an SRD monster index. */
  companion?: { name: string; description: string; statBlock: string; motive: string }
}

/** A seed as the DM browses it with the player: everything but the secrets. */
export type SeedPreview = Omit<CampaignSeed, "settingSecrets">

function preview({ settingSecrets: _secrets, ...rest }: CampaignSeed): SeedPreview {
  return rest
}

function readSeeds(): CampaignSeed[] {
  if (!fs.existsSync(seedFile)) {
    throw new Error("No campaign-seeds.json found at the project root.")
  }
  return readJson<CampaignSeed[]>(seedFile)
}

export function findSeed(id: string): CampaignSeed {
  const normalized = id.trim().toLowerCase()
  const seeds = readSeeds()
  const fuzzyId = fuzzyMatch(normalized, seeds.map(s => s.id))
  const seed = seeds.find(s => s.id.toLowerCase() === normalized) ?? seeds.find(s => s.id === fuzzyId)
  if (!seed) {
    throw new Error(`Campaign seed "${id}" not found`)
  }
  return seed
}

/** Lightweight browsing list -- id + teaser only, so a caller can pick one before loading its full composed content. */
export function listCampaignSeeds(): { id: string; teaser: string }[] {
  return readSeeds().map(({ id, teaser }) => ({ id, teaser }))
}

/** De-duplicates a list by exact `name`, keeping the first occurrence -- used for both locations and NPCs per KTD4. */
export function dedupeByName<T extends { name: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  return items.filter(item => {
    if (seen.has(item.name)) return false
    seen.add(item.name)
    return true
  })
}

export function randomCampaignSeed(recent: string[] = []): SeedPreview {
  return randomCampaignSeeds(1, Math.random, recent)[0]
}

/**
 * `count` different seeds in random order (every seed, if there are fewer), so each new campaign offers a fresh set of choices.
 * Seeds in `recent` (offered or started lately, in any campaign) are left out while enough others remain.
 */
export function randomCampaignSeeds(count: number, rng: Rng = Math.random, recent: string[] = []): SeedPreview[] {
  const all = readSeeds()
  const fresh = all.filter(s => !recent.includes(s.id))
  const pool = fresh.length >= count ? fresh : all
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  return pool.slice(0, count).map(preview)
}

/** Seeds offered or started, for recentPicks.ts to remember, by their real id (start_campaign's seedId is as typed). */
export function seedPicks(ids: string[]): Pick[] {
  const keep = keepFor(readSeeds().length)
  return ids.map(id => ({ table: "seeds", value: findSeed(id).id, keep }))
}

/** A villain a seed can be played with: its tone, and (unless it's a calamity, never fought) at most 5 CR above the seed's top level. */
export function bbegFitsSeed(seed: CampaignSeed, bbeg: LoreBBEG): boolean {
  if (bbeg.tone !== seed.tone) return false
  if (bbeg.archetype === "calamity" || !bbeg.statBlock) return true
  return (findMonster(bbeg.statBlock) as { challenge_rating: number }).challenge_rating <= seed.levelRange[1] + 5
}

/** The villains a seed can be rolled with: its default, plus (unless fixedVillain) its villainPool, or without one every villain of its tone, that fits it. */
export function seedVillains(id: string): LoreBBEG[] {
  const seed = findSeed(id)
  const pooled = (b: LoreBBEG) => !seed.fixedVillain && (seed.villainPool ? seed.villainPool.includes(b.name) : true) && bbegFitsSeed(seed, b)
  return listBBEGs().filter(b => b.name === seed.bbeg || pooled(b))
}

/** Rows whose key wasn't picked recently, or all of them if every one was. */
const notRecent = <T>(rows: T[], key: (row: T) => string, recent: string[] = []) => {
  const fresh = rows.filter(r => !recent.includes(key(r)))
  return fresh.length ? fresh : rows
}

/** Rolls the seed's villain from seedVillains, skipping villains in `recent` (picked lately, in any campaign) while others remain. */
export function rollBBEGForSeed(id: string, rng: Rng = Math.random, recent: string[] = []): string {
  return uniformPick(notRecent(seedVillains(id), b => b.name, recent), rng).name
}

/** lore_find's view of a seed: no secrets, since it's read while pitching premises to the player. */
export function findSeedPreview(id: string): SeedPreview {
  return preview(findSeed(id))
}

/** A situational twist that fits any premise (lore/seed-complications.json), rolled onto a seed at start. */
export interface SeedComplication {
  name: string
  text: string
  /** One of the MacGuffin tables' moods, filtered by the seed's tone through moodsByTone. */
  mood: string
  /** lore/content-topics.json ids this row touches, for lines and veils (topics.ts). */
  topics?: string[]
  /** Rolled though it touches a veil: narrate around it. */
  offscreen?: true
}

let complicationRows: SeedComplication[] | undefined
export function seedComplications(): SeedComplication[] {
  complicationRows ??= readJson<SeedComplication[]>(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/seed-complications.json"))
  return complicationRows
}

/** One or two complications in the tone's moods, none touching a line, skipping recent ones while others remain. */
export function rollComplications(tone: CampaignTone | undefined, rng: Rng = Math.random, recent: string[] = [], limits?: TopicLimits): SeedComplication[] {
  const fitting = byMood(withinLimits(seedComplications(), limits), tone ? mcguffinTables().moodsByTone[tone] : undefined)
  return pickDistinct(notRecent(fitting, c => c.name, recent), rng() < 0.5 ? 1 : 2, rng)
}

/**
 * start_campaign's roll for a seed: a villain (bbegOverride, if it names one, is taken as is, even off-tone) and
 * one or two complications, composed by loadCampaignSeed. `picks` are for recentPicks.ts to remember once saved.
 */
export function rollCampaignSeed(
  id: string,
  bbegOverride?: string,
  rng: Rng = Math.random,
  recent: RecentPicks = {},
  limits?: TopicLimits,
): { options: Omit<CampaignOptions, "name">; bbeg: string; complications: SeedComplication[]; picks: Pick[] } {
  const named = bbegOverride && bbegOverride.trim().toLowerCase() !== "random" ? findBBEG(bbegOverride).name : undefined
  const bbeg = named ?? rollBBEGForSeed(id, rng, recent.villains)
  const seed = findSeed(id)
  const complications = rollComplications(seed.tone, rng, recent.complications, limits)
  const opening = {
    pcHook: uniformPick(notRecent(seed.pcHooks, h => h, recent.pcHooks), rng),
    incitingIncident: uniformPick(notRecent(seed.incitingIncidents, i => i, recent.openings), rng),
  }
  const all = readSeeds()
  const picks: Pick[] = [
    { table: "villains", value: bbeg, keep: keepFor(listBBEGs().length) },
    ...complications.map(c => ({ table: "complications", value: c.name, keep: keepFor(seedComplications().length) })),
    { table: "pcHooks", value: opening.pcHook, keep: keepFor(all.flatMap(s => s.pcHooks).length) },
    { table: "openings", value: opening.incitingIncident, keep: keepFor(all.flatMap(s => s.incitingIncidents).length) },
  ]
  return { options: loadCampaignSeed(id, bbeg, complications, opening), bbeg, complications, picks }
}

/** A secret as the campaign stores it: the truth, then its clues in the form the brief strips. */
export const secretText = (s: LoreSecret) => `${s.text} Clues: ${s.clues.join("; ")}.`

/**
 * Composes a full campaign premise: the seed's setting plus its BBEG (or
 * bbegOverride, the villain rollCampaignSeed picked) -- the BBEG's own NPC
 * record, its minions, an optional companion, its tied locations, the seed's
 * setting secrets plus the villain's secrets and true goal as campaign secrets
 * (clues appended), any rolled complications, a quest carrying the hook, the
 * PC's way in, the opening leads, level range and escalation stages, and a
 * first log entry with the premise, pitch, tone and opening scene, so they
 * survive the first close_session summary.
 */
export function loadCampaignSeed(
  id: string,
  bbegOverride?: string,
  complications: SeedComplication[] = [],
  /** The rolled hook and opening scene; each defaults to the seed's first. */
  opening: { pcHook?: string; incitingIncident?: string } = {},
): Omit<CampaignOptions, "name"> {
  const seed = findSeed(id)
  const pcHook = opening.pcHook ?? seed.pcHooks[0]
  const incitingIncident = opening.incitingIncident ?? seed.incitingIncidents[0]
  const bbeg = findBBEG(bbegOverride ?? seed.bbeg)
  const complicationText = complications.map(c => `${c.name}: ${c.text}`).join(" ")
  const arc = villainArc(bbeg)
  const companionNPCs: NPC[] = seed.companion ? [{ ...seed.companion, disposition: "friendly" }] : []
  const locations = dedupeByName([...seed.startingLocations.map(findLocation), ...arc.locations])

  const hook = findQuestHook(bbeg.hook)
  const [minLevel, maxLevel] = seed.levelRange
  const quest: Quest = {
    ...arc.quest,
    levelRange: seed.levelRange,
    notes: [
      hook.description,
      hook.notes,
      `Why the PC (offer, don't assert): ${pcHook}`,
      `Opening leads:\n${numbered(seed.openingLeads)}`,
      `Suggested levels for one PC: ${minLevel}-${maxLevel}.`,
      complications.length ? `Complications: ${complicationText}` : "",
    ].filter(Boolean).join("\n\n"),
  }

  const premise = [
    `Campaign premise (seed ${seed.id}, tone ${seed.tone ?? "untagged"}): ${seed.currentSummary}`,
    `Pitch: ${seed.teaser}`,
    `Opening scene (offer it; adapt it to the PC): ${incitingIncident}`,
    ...(complications.length ? [`Complications: ${complicationText}`] : []),
  ].join("\n")

  // The villain's circle walks these lands too; a lore statBlock naming no SRD monster adds nothing.
  const circleTypes = arc.npcs.flatMap(n => {
    try {
      return n.statBlock ? [(findMonster(n.statBlock) as { type: string }).type.toLowerCase()] : []
    } catch {
      return []
    }
  })
  const wanderers = [...new Set([...(seed.wanderTypes ?? []), ...circleTypes])]

  return {
    currentSummary: seed.currentSummary,
    ...(wanderers.length ? { wanderers } : {}),
    quests: [quest],
    npcs: dedupeByName([...arc.npcs, ...companionNPCs]),
    locations,
    secrets: [...seed.settingSecrets.map(secretText), ...arc.secrets].map(text => ({ text, revealed: false })),
    log: [{ timestamp: new Date().toISOString(), text: premise }],
    ...(seed.tone ? { tone: seed.tone } : {}),
  }
}

const numbered = (items: string[]) => items.map((item, i) => `${i + 1}. ${item}`).join("\n")

/** The levels a villain of this CR is met at: up to its CR (at least 4), five levels wide. */
export function levelRangeForCR(cr: number): [number, number] {
  const top = Math.min(20, Math.max(4, Math.round(cr)))
  return [Math.max(1, top - 4), top]
}

/**
 * A villain as a campaign threat: its NPC (public motive; the true goal is only a secret), lieutenants (with their motives), tied places, hook quest with its
 * escalation track (with a level range from its CR; a calamity, which isn't fought, gets none here), and its own secrets (clues appended) and true goal as secrets.
 */
export function villainArc(bbeg: LoreBBEG, campaignNpcs: NPC[] = []): CampaignArc {
  const hook = findQuestHook(bbeg.hook)
  // A lieutenant this campaign already saw fall stays out of the new circle.
  const fallen = (name: string) => campaignNpcs.some(n => n.name === name && isDefeatedNPC(n))
  const lieutenants: NPC[] = bbeg.minions.filter(name => !fallen(name)).map(name => {
    const npc = findNPC(name)
    return { name: npc.name, description: npc.description, disposition: npc.disposition, statBlock: npc.statBlock, ...(npc.motive ? { motive: npc.motive } : {}) }
  })
  return {
    npcs: dedupeByName([{ name: bbeg.name, description: bbeg.description, disposition: bbeg.disposition, statBlock: bbeg.statBlock, ...(bbeg.motive ? { motive: bbeg.motive } : {}) }, ...lieutenants]),
    locations: dedupeByName(bbeg.tiedLocations.map(findLocation)),
    quest: {
      name: hook.name,
      status: "active",
      notes: [hook.description, hook.notes].filter(Boolean).join("\n\n"),
      escalationStages: bbeg.escalation,
      escalationStage: 1,
      villain: bbeg.name,
      kind: "villain",
      ...(bbeg.archetype !== "calamity" && bbeg.statBlock
        ? { levelRange: levelRangeForCR((findMonster(bbeg.statBlock) as { challenge_rating: number }).challenge_rating) }
        : {}),
    },
    secrets: [...(bbeg.secrets ?? []).map(secretText), bbeg.trueGoal],
  }
}
