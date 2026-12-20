/**
 * The wandering-encounter clock behind encounter_check: whether a random fight fires on this check, by
 * tempo preset, and what an empty check turns up instead (tracks, a hazard, a discovery, a stranger, or a
 * story thread for threats.ts). Its memory (danger counter, post-fight lull, foreshadowed group, recent
 * picks) is kept on the campaign so a skipped log line can't reset it. Pure: no campaign or storage.
 * Parameters come from reports/Random encounter design decisions.md (a simulation, not playtested).
 */

import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"
import { uniformPick, type Rng } from "./dice.js"
import { suggestEncounterDifficulty } from "./encounter.js"
import { withinLimits, type TopicLimits } from "./topics.js"
import { findQuestHook, listBBEGs, listLocations, listNPCs, listQuestHooks, type LoreNPC } from "./lore.js"
import { fitsWanderers, rollEncounter, rollNPC, type RollableDifficulty, type RolledEncounter, type RolledNPC } from "./randomTables.js"

export const TEMPOS = ["steady", "gentle", "swingy"] as const
export type Tempo = (typeof TEMPOS)[number]
const DEFAULT_TEMPO: Tempo = "steady"

interface TempoPreset {
  /** Fight chance out of 20 on the first check after the lull. */
  base: number
  /** Added to the chance (out of 20) for each quiet check since the last fight. */
  step: number
  /** Checks after a fight on which no fight can fire. */
  lull: number
  /** Chance a fight brings a second one on the next check. */
  chain: number
  /** A fight is forced once this many quiet checks would pass. */
  droughtCap?: number
  weights: Record<RollableDifficulty, number>
}

// Wanderers land on an already-full day: lighter than roll_encounter's planned-fight mix (2/4/3/1).
const WANDERING: Record<RollableDifficulty, number> = { easy: 8, medium: 8, hard: 3, deadly: 1 }

/** Same danger, different rhythm: steady and swingy average ~4.2 checks between fights, gentle ~6.1. */
const TEMPO_PRESETS: Record<Tempo, TempoPreset> = {
  steady: { base: 2, step: 3, lull: 1, chain: 0, weights: WANDERING },
  gentle: { base: 1, step: 2, lull: 2, chain: 0, weights: WANDERING },
  swingy: { base: 5, step: 0, lull: 1, chain: 0.2, droughtCap: 12, weights: { easy: 10, medium: 4, hard: 4, deadly: 2 } },
}

const RECENT_TYPES = 3
const RECENT_ENTRIES = 6

export interface EncounterClock {
  tempo: Tempo
  /** Checks since the last fight that came up empty; each raises the next fight chance. */
  quietChecks: number
  /** Checks left in the post-fight lull. */
  lull: number
  /** Swingy chain: the next check is a follow-up fight. */
  chainNext?: boolean
  /** A group whose tracks the party has found: the next fight is these creatures. */
  foreshadowed?: RolledEncounter
  /** The last check's fight group, until start_encounter fromCheck uses it or the next check replaces it. */
  lastFight?: { monster: string; count: number }
  /** Monster types of the last few rolled fights, skipped when another type fits. */
  recentTypes: string[]
  /** The last few hazards and discoveries, skipped on the next picks. */
  recentEntries: string[]
  /** Checks rolled so far in this campaign (threats.ts spaces a threat's moves by it). */
  checks: number
}

export function newClock(tempo: Tempo = DEFAULT_TEMPO): EncounterClock {
  return { tempo, quietChecks: 0, lull: 0, recentTypes: [], recentEntries: [], checks: 0 }
}

const strings = (xs: unknown, keep: number) => (Array.isArray(xs) ? xs.filter((x): x is string => typeof x === "string").slice(-keep) : [])

/** A saved clock made safe to use: unknown tempo -> default, counters whole and non-negative. */
export function normalizeClock(raw: Partial<EncounterClock> | undefined): EncounterClock | undefined {
  if (!raw) return undefined
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0)
  const f = raw.foreshadowed
  return {
    tempo: TEMPOS.includes(raw.tempo as Tempo) ? (raw.tempo as Tempo) : DEFAULT_TEMPO,
    quietChecks: count(raw.quietChecks),
    lull: count(raw.lull),
    ...(raw.chainNext ? { chainNext: true } : {}),
    ...(f && typeof f.monster === "string" && typeof f.count === "number" ? { foreshadowed: f } : {}),
    ...(typeof raw.lastFight?.monster === "string" && Number.isInteger(raw.lastFight.count) && raw.lastFight.count > 0
      ? { lastFight: { monster: raw.lastFight.monster, count: raw.lastFight.count } }
      : {}),
    recentTypes: strings(raw.recentTypes, RECENT_TYPES),
    recentEntries: strings(raw.recentEntries, RECENT_ENTRIES),
    checks: count(raw.checks),
  }
}

/** The chance, out of 20, that the next check is a fight (a pending chain is certain). */
export function fightChance(clock: EncounterClock, pull = 0): number {
  if (clock.chainNext) return 20
  if (clock.lull > 0) return 0
  const preset = TEMPO_PRESETS[clock.tempo]
  if (preset.droughtCap && clock.quietChecks + 1 >= preset.droughtCap) return 20
  // A pull (something the party carries draws trouble) adds to the chance, but never ends a lull.
  return Math.min(20, preset.base + preset.step * clock.quietChecks + pull)
}

/** A fight happened (rolled here or started by hand): reset the danger counter and start the lull. A pending chain survives. */
export function afterFight(clock: EncounterClock, monsterType?: string): EncounterClock {
  return {
    ...clock,
    quietChecks: 0,
    lull: TEMPO_PRESETS[clock.tempo].lull,
    recentTypes: monsterType ? [...clock.recentTypes, monsterType].slice(-RECENT_TYPES) : clock.recentTypes,
  }
}

/** What get_campaign shows: the tempo and the next check's fight chance (smoothing is a published rule, not a hidden one). */
export function encounterClockView(clock: EncounterClock, pull = 0) {
  return { tempo: clock.tempo, nextFightChance: `${fightChance(clock, pull)}/20`, quietChecks: clock.quietChecks, ...(clock.lull ? { lull: clock.lull } : {}) }
}

const REACTIONS: [max: number, attitude: string][] = [
  [2, "hostile -- attacks"],
  [5, "unfriendly"],
  [8, "uncertain"],
  [11, "indifferent"],
  [12, "friendly"],
]

/** Rows of the given moods, or every row when there are no moods or none fit. */
export function byMood<T extends { mood: string }>(rows: T[], moods: string[] | undefined): T[] {
  const fitting = moods ? rows.filter(r => moods.includes(r.mood)) : rows
  return fitting.length ? fitting : rows
}

/** How many rows each hazard/discovery table has (for how many recent picks to remember). */
export const encounterTableSize = (table: "hazards" | "discoveries") => encounterTables()[table].length

type EncounterRow = { text: string; mood: string; topics?: string[] }
let tables: { hazards: EncounterRow[]; discoveries: EncounterRow[] } | undefined
function encounterTables() {
  tables ??= readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/encounter-tables.json"))
  return tables!
}

/** How often a stranger is a lore NPC, and a discovery points to a lore place or quest hook: low, so the rolled tables stay the norm. */
export const LORE_CHANCE = { stranger: 0.25, discovery: 0.2 }

/** A lore place or quest hook a discovery points to. */
export type LoreLead = { kind: "location" | "hook"; name: string; description: string; notes?: string; offscreen?: true }

type LoreOptions = { moods?: string[]; limits?: TopicLimits; known?: string[]; recent?: { loreNpcs?: string[]; loreLeads?: string[] } }

// Villains own their lieutenants, tied places and hooks: those come through threats, never as chance meetings.
const villainOwned = () => {
  const bbegs = listBBEGs()
  return new Set([...bbegs.flatMap(b => b.minions), ...bbegs.flatMap(b => b.tiedLocations), ...bbegs.map(b => findQuestHook(b.hook).name)])
}

/** Lore rows a chance meeting may draw on: not the villains', not already in the campaign, no line topic, the tone's moods first, recent ones skipped while others are left. */
function loreCandidates<T extends { name: string; mood?: string; topics?: string[] }>(rows: T[], options: LoreOptions, recent: string[] = []) {
  const owned = villainOwned()
  const known = new Set(options.known ?? [])
  const free = withinLimits(rows, options.limits).filter(r => !owned.has(r.name) && !known.has(r.name))
  const fitting = byMood(free.map(r => ({ ...r, mood: r.mood ?? "" })), options.moods)
  const fresh = fitting.filter(r => !recent.includes(r.name))
  return fresh.length ? fresh : fitting
}

function pickLoreNpc(options: LoreOptions, rng: Rng): (LoreNPC & { offscreen?: true }) | undefined {
  const pool = loreCandidates(listNPCs(), options, options.recent?.loreNpcs)
  return pool.length ? uniformPick(pool, rng) : undefined
}

function pickLoreLead(options: LoreOptions, rng: Rng): LoreLead | undefined {
  const leads = [
    ...listLocations().map(l => ({ ...l, kind: "location" as const })),
    ...listQuestHooks().map(h => ({ ...h, kind: "hook" as const })),
  ]
  const pool = loreCandidates(leads, options, options.recent?.loreLeads)
  if (!pool.length) return undefined
  const { kind, name, description, notes, offscreen } = uniformPick(pool, rng)
  return { kind, name, description, ...(notes ? { notes } : {}), ...(offscreen ? { offscreen } : {}) }
}

/** How many lore entries a chance meeting draws from (for how many recent picks to remember). */
export const loreTableSize = (table: "loreNpcs" | "loreLeads") => (table === "loreNpcs" ? listNPCs().length : listLocations().length + listQuestHooks().length)

/** What an empty check turns up, on a d8. Chaos plays no part: it is the oracle's setting only. */
type EmptyCheckOutcome = "quiet" | "tracks" | "hazard" | "discovery" | "stranger" | "thread"
const D8: EmptyCheckOutcome[] = ["quiet", "tracks", "hazard", "discovery", "stranger", "thread", "thread", "thread"]

export function emptyCheckOutcome(d8: number): EmptyCheckOutcome {
  return D8[d8 - 1]
}

interface WanderingEncounter extends RolledEncounter {
  /** 2d6 attitude, so a meeting needn't default to a fight. */
  reaction: { roll: number; attitude: string }
  /** 2d6 x 10 ft: how far off the group is when the party can first notice it. */
  distanceFeet: number
  /** Hard or deadly: narrate signs (tracks, a sound, a sighting at distance) before the creatures are in reach. */
  signsFirst: boolean
}

export interface EncounterCheck {
  tempo: Tempo
  /** The fight chance this check rolled against, out of 20. */
  chance: number
  /** Undefined when nothing was rolled (a chained fight). */
  d20?: number
  /** On an empty check: the d8 that picked what turned up. */
  d8?: number
  outcome: "fight" | EmptyCheckOutcome
  /** This fight is a Swingy follow-up to the last one. */
  chained: boolean
  encounter?: WanderingEncounter
  /** On tracks: the creatures whose traces the party finds -- the next fight is them. */
  tracksOf?: RolledEncounter
  /** On a hazard or discovery: the prompt to build the scene from. */
  prompt?: string
  /** Sometimes, on a discovery: the lore place or quest hook it points to (upsert_location / upsert_quest once the party follows it). */
  leadsTo?: LoreLead
  /** Sometimes, on a stranger: a lore NPC instead of a rolled one (upsert_npc if they matter). */
  loreNpc?: LoreNPC & { offscreen?: true }
  /** The prompt touches one of the campaign's veils: it happens off-screen. */
  offscreen?: true
  stranger?: RolledNPC
  /** The clock after this check, to save on the campaign. */
  clock: EncounterClock
}

/**
 * One encounter check: roll against the clock; on a fight roll (or reuse the foreshadowed) group, its
 * reaction and distance; otherwise a d8 for what turns up. A "thread" outcome is resolved by the caller
 * (threats.ts), since it changes the campaign. Throws (leaving the clock unsaved) if no group fits.
 */
export function checkForEncounter(
  clock: EncounterClock,
  partyLevels: number[],
  options: {
    type?: string
    /** What wanders here, used when no type is given (see rollEncounter). */
    wanderers?: string[]
    pull?: number
    /** The campaign tone's moods: hazards and discoveries of these moods come first (all of them, if none fit). */
    moods?: string[]
    /** The campaign's line and veil topics: hazards and discoveries touching a line are never rolled, a veil's come back offscreen. */
    limits?: TopicLimits
    /** Hazards, discoveries, stranger traits and lore entries picked recently in any campaign, skipped while others are left. */
    recent?: Partial<Record<"hazards" | "discoveries" | "npcWants" | "npcMoods" | "npcQuirks" | "loreNpcs" | "loreLeads", string[]>>
    /** Names already in the campaign (NPCs, locations, quests): a lore pick never repeats one. */
    known?: string[]
  } = {},
  rng: Rng = Math.random,
): EncounterCheck {
  clock = { ...clock, checks: (clock.checks ?? 0) + 1 }
  const die = (sides: number) => Math.floor(rng() * sides) + 1
  const preset = TEMPO_PRESETS[clock.tempo]
  const { type, wanderers } = options
  const rollGroup = () => rollEncounter(partyLevels, { type, wanderers, weights: preset.weights, capDeadly: true, avoidTypes: clock.recentTypes }, rng)
  // Foreshadowed creatures come back only while they still fit: the same difficulty for today's party, and the place's type or wanderers.
  const f = clock.foreshadowed
  const fitsPlace = (g: RolledEncounter) =>
    type ? g.type.toLowerCase() === type.trim().toLowerCase() : !wanderers?.length || fitsWanderers({ name: g.monster, type: g.type }, wanderers)
  const foreshadowed =
    f && fitsPlace(f) &&
    suggestEncounterDifficulty(partyLevels, Array(f.count).fill(f.totalMonsterXP / f.count)).difficulty === f.difficulty
      ? f
      : undefined
  const chance = fightChance(clock, options.pull ?? 0)
  const chained = !!clock.chainNext
  const d20 = chained ? undefined : die(20)
  const base = { tempo: clock.tempo, chance, ...(d20 !== undefined ? { d20 } : {}), chained }

  if (chained || d20! > 20 - chance) {
    const group = foreshadowed ?? rollGroup()
    const reactionRoll = die(6) + die(6)
    const encounter: WanderingEncounter = {
      ...group,
      reaction: { roll: reactionRoll, attitude: REACTIONS.find(([max]) => reactionRoll <= max)![1] },
      distanceFeet: (die(6) + die(6)) * 10,
      signsFirst: !foreshadowed && (group.difficulty === "hard" || group.difficulty === "deadly"),
    }
    // A chained fight never chains again; this check's chain (if any) and the foreshadowed group are spent either way.
    const { chainNext: _spent, foreshadowed: _met, ...after } = afterFight(clock, group.type)
    const chainNext = !chained && preset.chain > 0 && rng() < preset.chain
    const kept = { ...after, lastFight: { monster: group.monster, count: group.count } }
    return { ...base, outcome: "fight", encounter, clock: chainNext ? { ...kept, chainNext } : kept }
  }

  // A fight the party never started is gone once the next check is rolled.
  const { lastFight: _gone, ...rest } = clock
  const next = rest.lull > 0 ? { ...rest, lull: rest.lull - 1 } : { ...rest, quietChecks: rest.quietChecks + 1 }
  const d8 = die(8)
  const outcome = emptyCheckOutcome(d8)
  const result = { ...base, d8, outcome }
  if (outcome === "tracks") {
    // Signs of the same creatures again mean they're closer, not a second group.
    const tracksOf = foreshadowed ?? rollGroup()
    return { ...result, tracksOf, clock: { ...next, foreshadowed: tracksOf } }
  }
  if (outcome === "hazard" || outcome === "discovery") {
    const table = outcome === "hazard" ? "hazards" : "discoveries"
    const rows = withinLimits(encounterTables()[table], options.limits)
    // Every row is a line: nothing turns up.
    if (rows.length === 0) return { ...result, outcome: "quiet", clock: next }
    const fitting = byMood(rows, options.moods)
    const unseen = (skip: string[]) => fitting.filter(e => !skip.includes(e.text))
    // Skip this campaign's recent entries and other campaigns' recent picks; then only this campaign's; then none.
    const pool = [unseen([...clock.recentEntries, ...(options.recent?.[table] ?? [])]), unseen(clock.recentEntries), fitting].find(p => p.length)!
    const { text: prompt, offscreen } = uniformPick(pool, rng)
    const leadsTo = outcome === "discovery" && rng() < LORE_CHANCE.discovery ? pickLoreLead(options, rng) : undefined
    return { ...result, prompt, ...(offscreen ? { offscreen } : {}), ...(leadsTo ? { leadsTo } : {}), clock: { ...next, recentEntries: [...next.recentEntries, prompt].slice(-RECENT_ENTRIES) } }
  }
  if (outcome === "stranger") {
    const loreNpc = rng() < LORE_CHANCE.stranger ? pickLoreNpc(options, rng) : undefined
    return { ...result, ...(loreNpc ? { loreNpc } : { stranger: rollNPC(rng, options.recent, options.known) }), clock: next }
  }
  return { ...result, clock: next }
}
