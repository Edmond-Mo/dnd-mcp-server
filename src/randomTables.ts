/** Random tables the DM rolls on instead of inventing: a passing NPC, and a fight sized to the party. No MCP/transport imports. */

import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"
import { uniformPick, weightedPick, type Rng } from "./dice.js"
import { suggestEncounterDifficulty, type EncounterDifficulty, type EncounterDifficultyResult } from "./encounter.js"
import { listMonsterXP } from "./srd.js"
import { keepFor, type Pick as RecentPick } from "./recentPicks.js"

interface NpcTables {
  firstNames: string[]
  surnames: string[]
  occupations: string[]
  wants: string[]
  manners: string[]
  quirks: string[]
  virtues: string[]
  flaws: string[]
  temperaments: string[]
  looks: string[]
  reactions: Record<PressureSituation, string[]>
  drives: string[]
  moods: string[]
}

/** The pressure points worth deciding before play, so the DM doesn't improvise them generically. */
export const PRESSURE_SITUATIONS = ["attacked", "bribed", "threatened", "betrayed", "flattered"] as const
export type PressureSituation = (typeof PRESSURE_SITUATIONS)[number]

let tables: NpcTables | undefined
function npcTables(): NpcTables {
  tables ??= readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/npc-tables.json"))
  return tables!
}

export interface RolledNPC {
  name: string
  occupation: string
  wants: string
  /** How they talk: a register to voice, not lines to quote. */
  manner: string
  quirk: string
  /** What makes them worth having around. */
  virtue: string
  /** Where the friction comes from; rolled independently of the virtue, so the two may pull against each other. */
  flaw: string
  temperament: string
  /** A first-glance detail to describe. */
  look: string
  /** How hard they chase `wants`, from idle wish to obsession. */
  drive: string
  /** What they do under each kind of pressure. */
  reactions: Record<PressureSituation, string>
  /** How they are right now, for the first scene only: a mood, not a trait. */
  mood: string
}

/**
 * Wants, moods and quirks picked lately in any campaign (recentPicks.ts tables npcWants/npcMoods/npcQuirks), skipped while others are left.
 * `taken`: names already in play (campaign NPCs, party, places); no rolled first name or surname repeats a word of one.
 */
export function rollNPC(rng: Rng = Math.random, recent: Partial<Record<"npcWants" | "npcMoods" | "npcQuirks", string[]>> = {}, taken: string[] = []): RolledNPC {
  const t = npcTables()
  const fresh = (rows: string[], skip: string[] = []) => {
    const left = rows.filter(r => !skip.includes(r))
    return uniformPick(left.length ? left : rows, rng)
  }
  const takenWords = taken.flatMap(n => n.toLowerCase().split(/\s+/))
  const freshName = (rows: string[]) => fresh(rows, rows.filter(r => takenWords.includes(r.toLowerCase())))
  return {
    name: `${freshName(t.firstNames)} ${freshName(t.surnames)}`,
    occupation: uniformPick(t.occupations, rng),
    wants: fresh(t.wants, recent.npcWants),
    manner: uniformPick(t.manners, rng),
    quirk: fresh(t.quirks, recent.npcQuirks),
    virtue: uniformPick(t.virtues, rng),
    flaw: uniformPick(t.flaws, rng),
    temperament: uniformPick(t.temperaments, rng),
    look: uniformPick(t.looks, rng),
    drive: uniformPick(t.drives, rng),
    reactions: Object.fromEntries(PRESSURE_SITUATIONS.map(s => [s, uniformPick(t.reactions[s], rng)])) as Record<PressureSituation, string>,
    mood: fresh(t.moods, recent.npcMoods),
  }
}

/** What a rolled NPC took from the tables that repeat most noticeably, for recentPicks.ts to remember. */
export function npcPicks(npc: Pick<RolledNPC, "wants" | "mood" | "quirk">): RecentPick[] {
  const t = npcTables()
  return [
    { table: "npcWants", value: npc.wants, keep: keepFor(t.wants.length) },
    { table: "npcMoods", value: npc.mood, keep: keepFor(t.moods.length) },
    { table: "npcQuirks", value: npc.quirk, keep: keepFor(t.quirks.length) },
  ]
}

export type RollableDifficulty = Exclude<EncounterDifficulty, "trivial">

// Mostly medium and hard, sometimes easy, rarely deadly.
const DIFFICULTY_WEIGHTS: Record<RollableDifficulty, number> = { easy: 2, medium: 4, hard: 3, deadly: 1 }
const MAX_COUNT = 8
/** "Deadly" has no upper bound in the DMG math; a capped roll keeps the group within this multiple of the threshold. */
const DEADLY_CAP = 1.5

export interface RolledEncounter extends EncounterDifficultyResult {
  monster: string
  type: string
  count: number
  difficultyRolled: boolean
}

/**
 * Rolls a fight: the difficulty (unless given), then a group size that some monster fits, then
 * one monster type that lands exactly on that difficulty for this party. Throws if nothing fits.
 */
export function rollEncounter(
  partyLevels: number[],
  options: {
    difficulty?: RollableDifficulty
    type?: string
    /** Difficulty weights when the dice pick it; defaults to the planned-fight mix. */
    weights?: Record<RollableDifficulty, number>
    /** Keep a deadly group under DEADLY_CAP x the party's deadly threshold. */
    capDeadly?: boolean
    /** Monster types to skip when another type also fits (recently seen ones). */
    avoidTypes?: string[]
    /** What wanders here (types, or "monster:<name>"), used when no type is given; anything, if none of them fits. */
    wanderers?: string[]
  } = {},
  rng: Rng = Math.random,
): RolledEncounter {
  const weights = options.weights ?? DIFFICULTY_WEIGHTS
  const difficulties = Object.keys(weights) as RollableDifficulty[]
  const type = options.type?.trim().toLowerCase()
  const wanderers = !type && options.wanderers?.length ? options.wanderers : undefined
  const pool = listMonsterXP().filter(m => m.xp > 0 && (type ? m.type.toLowerCase() === type : !wanderers || fitsWanderers(m, wanderers)))
  const avoid = new Set((options.avoidTypes ?? []).map(t => t.toLowerCase()))
  const fitsFor = (monsters: typeof pool, difficulty: RollableDifficulty) => {
    const fits = new Map<number, typeof pool>()
    for (let count = 1; count <= MAX_COUNT; count++) {
      const matching = monsters.filter(m => {
        const result = suggestEncounterDifficulty(partyLevels, Array(count).fill(m.xp))
        return result.difficulty === difficulty && !(options.capDeadly && difficulty === "deadly" && result.adjustedXP > DEADLY_CAP * result.partyThresholds.deadly)
      })
      if (matching.length > 0) fits.set(count, matching)
    }
    return fits
  }
  const fitsAt = (difficulty: RollableDifficulty) => {
    const fresh = fitsFor(pool.filter(m => !avoid.has(m.type.toLowerCase())), difficulty)
    return fresh.size > 0 || avoid.size === 0 ? fresh : fitsFor(pool, difficulty)
  }
  let difficulty = options.difficulty ?? weightedPick(difficulties, d => weights[d], rng)
  let fits = fitsAt(difficulty)
  // A rolled difficulty nothing fits (a solo level-1 PC has no medium beast group) is rolled again among
  // those that do, instead of throwing: a throw after the encounter check's d20 would make its retry a reroll.
  if (fits.size === 0 && !options.difficulty) {
    const possible = difficulties.filter(d => d !== difficulty && weights[d] > 0 && fitsAt(d).size > 0)
    if (possible.length > 0) {
      difficulty = weightedPick(possible, d => weights[d], rng)
      fits = fitsAt(difficulty)
    }
  }
  // The place's creatures can't make any fight for this party (too weak or too strong): roll from anything instead.
  if (fits.size === 0 && wanderers) return rollEncounter(partyLevels, { ...options, wanderers: undefined }, rng)
  if (fits.size === 0) {
    throw new Error(`No ${type ? `${type} ` : ""}monster group of 1-${MAX_COUNT} makes a ${difficulty} fight for party levels [${partyLevels.join(", ")}].`)
  }
  const count = uniformPick([...fits.keys()], rng)
  const monster = uniformPick(fits.get(count)!, rng)
  return {
    monster: monster.name,
    type: monster.type,
    count,
    difficultyRolled: !options.difficulty,
    ...suggestEncounterDifficulty(partyLevels, Array(count).fill(monster.xp)),
  }
}

const PINNED = "monster:"

/** Whether a monster is one of these wanderers: its type is listed, or its exact name is pinned ("monster:Troll"). */
export function fitsWanderers(monster: { name: string; type: string }, wanderers: string[]): boolean {
  return wanderers.some(w => {
    const entry = w.trim().toLowerCase()
    return entry.startsWith(PINNED) ? entry.slice(PINNED.length).trim() === monster.name.toLowerCase() : entry === monster.type.toLowerCase()
  })
}

/** Throws on a wanderers entry naming no SRD (or homebrew) monster type or exact monster name, so a typo can't widen every roll. */
export function assertWanderers(wanderers: string[]): void {
  const monsters = listMonsterXP()
  const bad = wanderers.filter(w => !monsters.some(m => fitsWanderers(m, [w])))
  if (bad.length > 0) {
    const types = [...new Set(monsters.map(m => m.type.toLowerCase()))].sort()
    throw new Error(`Unknown wanderers ${bad.map(b => `"${b}"`).join(", ")}: use a monster type (${types.join(", ")}) or "monster:<exact monster name>".`)
  }
}
