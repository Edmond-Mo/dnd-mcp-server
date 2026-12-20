/**
 * The oracle's narrative content: grounded random events (a focus, a real campaign referent picked
 * in code, a verb+noun spark) and the price on a "no, and". dice.ts owns the band arithmetic; this
 * file composes it. Read-only: it never changes the campaign -- the DM makes a result canon by
 * logging its `logLine`. No MCP/transport imports.
 */

import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"
import { campaignConstraints, isDefeatedNPC, type Campaign, type LinesAndVeils } from "./campaign.js"
import { oracleResult, resolveOracleOdds, uniformPick, weightedPick, type OracleOdds, type OracleRoll, type Rng } from "./dice.js"

/** Every event's logLine starts with this, so later events can find recent picks in the log. */
export const ORACLE_EVENT_PREFIX = "Oracle event:"
/** How many recent oracle-event log lines count against an entity being picked again. */
const RECENT_EVENT_WINDOW = 20
/** Weight multiplier for an entity a recent oracle event already picked: a mild nudge, so surprise returns still happen. */
const RECENT_PENALTY = 0.6

export interface OracleCandidates {
  npcs: { name: string; disposition: string; motive?: string }[]
  /** held: the quest already moved this session (threats.ts's session cap), so the oracle only foreshadows it. */
  quests: { name: string; nextStage?: string; held?: true }[]
  secrets: string[]
  locations: string[]
  /** Text of the last few log entries starting with ORACLE_EVENT_PREFIX. */
  recentEvents: string[]
  constraints?: LinesAndVeils
}

/** What the oracle may draw on from a campaign: who and what exists, recent oracle picks, and hard limits. */
export function oracleCandidates(campaign: Campaign): OracleCandidates {
  const limits = campaignConstraints(campaign)
  return {
    npcs: campaign.npcs.filter(n => !isDefeatedNPC(n)).map(n => ({ name: n.name, disposition: n.disposition, ...(n.motive ? { motive: n.motive } : {}) })),
    quests: campaign.quests
      .filter(q => q.status === "active")
      .map(q => {
        // escalationStage is 1-indexed and counts stages reached, so it is also the next stage's 0-based index.
        const nextStage = q.escalationStages?.[q.escalationStage ?? 0]
        return { name: q.name, ...(nextStage ? { nextStage } : {}), ...(q.movedThisSession ? { held: true as const } : {}) }
      }),
    secrets: campaign.secrets.filter(s => !s.revealed).map(s => s.text),
    locations: campaign.locations.map(l => l.name),
    recentEvents: campaign.log.map(e => e.text).filter(t => t.startsWith(ORACLE_EVENT_PREFIX)).slice(-RECENT_EVENT_WINDOW),
    ...(limits ? { constraints: limits } : {}),
  }
}

export type OracleFocus = "npc_acts" | "quest_moves" | "secret_foreshadowed" | "location_shifts" | "pc_fortune" | "current_context"

export type OracleReferent =
  | { kind: "npc"; name: string; disposition: string; motive?: string }
  | { kind: "quest"; name: string; nextStage?: string; held?: true }
  | { kind: "secret"; text: string }
  | { kind: "location"; name: string }

export interface OracleEvent {
  focus: OracleFocus
  referent?: OracleReferent
  spark: { verb: string; noun: string }
  /** One instruction for the narrator -- direction, not prose to repeat. */
  guidance: string
}

// shortcut: in-house weights (Mythic's 2e ranges are unverified), tune after play.
const FOCI: { focus: OracleFocus; weight: number }[] = [
  { focus: "npc_acts", weight: 30 },
  { focus: "quest_moves", weight: 20 },
  { focus: "secret_foreshadowed", weight: 10 },
  { focus: "location_shifts", weight: 10 },
  { focus: "pc_fortune", weight: 15 },
  { focus: "current_context", weight: 15 },
]

function referentsFor(focus: OracleFocus, c: OracleCandidates): OracleReferent[] {
  switch (focus) {
    case "npc_acts": return c.npcs.map(n => ({ kind: "npc", ...n }))
    case "quest_moves": return c.quests.map(q => ({ kind: "quest", ...q }))
    case "secret_foreshadowed": return c.secrets.map(text => ({ kind: "secret", text }))
    case "location_shifts": return c.locations.map(name => ({ kind: "location", name }))
    default: return []
  }
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** True if a recent oracle event names this key as a whole word/phrase ("Al" doesn't match "Alley"). */
function recentlyPicked(key: string, recentEvents: string[]): boolean {
  const pattern = new RegExp(`(^|\\W)${escapeRegExp(key)}(\\W|$)`, "i")
  return recentEvents.some(t => pattern.test(t))
}

/** Lasting importance raises an entity's weight (Mythic lists a key element up to 3 times); a recent oracle pick lowers it. */
function referentWeight(r: OracleReferent, recentEvents: string[]): number {
  const important = (r.kind === "npc" && r.motive) || (r.kind === "quest" && r.nextStage) || r.kind === "secret"
  // Secrets never reach the log (see askOracle), so only named referents can be recent.
  const recent = r.kind !== "secret" && recentlyPicked(r.name, recentEvents)
  return (important ? 2 : 1) * (recent ? RECENT_PENALTY : 1)
}

function guidanceFor(focus: OracleFocus, r?: OracleReferent): string {
  const spark = "read the spark as direction, not a literal object"
  switch (r?.kind) {
    case "npc": return `Show ${r.name} acting on their own agenda${r.motive ? ` (${r.motive})` : ""} right now; ${spark}.`
    case "quest": if (r.held) return `Show a sign that "${r.name}" is gathering (next: ${r.nextStage}): don't move it on.`
      return `Move "${r.name}" forward or toward its next threat${r.nextStage ? ` (${r.nextStage})` : ""} -- a suggestion: don't close it or advance its stage unless play earns it.`
    case "secret": return `Hint at this secret through a clue, rumor or detail; do not reveal it.`
    case "location": return `Something changes at ${r.name}; ${spark}.`
  }
  return focus === "pc_fortune"
    ? `Something turns for or against the party right now; let the spark decide which.`
    : `Something new happens in the current scene; ${spark}.`
}

let words: { verbs: string[]; nouns: string[] } | undefined
function sparkWords() {
  words ??= readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/oracle-words.json"))
  return words!
}

/** Rolls a random event: a focus (never one with nothing to point at), a real referent from the campaign, and a spark. */
export function rollOracleEvent(candidates: OracleCandidates | undefined, rng: Rng = Math.random): OracleEvent {
  const c = candidates ?? { npcs: [], quests: [], secrets: [], locations: [], recentEvents: [] }
  const { focus } = weightedPick(FOCI, f => (f.focus === "pc_fortune" || f.focus === "current_context" || referentsFor(f.focus, c).length > 0 ? f.weight : 0), rng)
  const pool = referentsFor(focus, c)
  const referent = pool.length > 0 ? weightedPick(pool, r => referentWeight(r, c.recentEvents), rng) : undefined
  const { verbs, nouns } = sparkWords()
  const spark = { verb: uniformPick(verbs, rng), noun: uniformPick(nouns, rng) }
  return { focus, ...(referent ? { referent } : {}), spark, guidance: guidanceFor(focus, referent) }
}

export interface OraclePrice {
  category: string
  /** The server tool that usually carries this consequence out, if any. */
  suggestedTool?: string
}

// Adapted from Ironsworn's "Pay the Price" table (Shawn Tomkin, CC BY 4.0): same bell-shaped d100
// weights, rows rewritten for D&D tools. Its two "roll again" extremes become "return two prices".
const PRICES: (OraclePrice & { weight: number })[] = [
  { weight: 2, category: "roll_twice" },
  { weight: 3, category: "Someone the party trusted loses faith in them, or acts against them", suggestedTool: "upsert_npc" },
  { weight: 4, category: "Someone the party cares about is exposed to danger" },
  { weight: 7, category: "The party is separated from something or someone" },
  { weight: 7, category: "Their action has an unintended effect" },
  { weight: 9, category: "Something of value is lost or destroyed", suggestedTool: "character_item" },
  { weight: 9, category: "The current situation worsens", suggestedTool: "upsert_quest" },
  { weight: 9, category: "A new danger or foe is revealed", suggestedTool: "upsert_npc" },
  { weight: 9, category: "It costs time or puts them at a disadvantage" },
  { weight: 9, category: "It is harmful", suggestedTool: "apply_damage" },
  { weight: 8, category: "It is stressful or draining", suggestedTool: "add_condition" },
  { weight: 9, category: "A surprising development complicates a quest", suggestedTool: "upsert_quest" },
  { weight: 5, category: "It wastes resources -- gold, supplies, spell slots or uses", suggestedTool: "character_resource" },
  { weight: 4, category: "It forces them to act against their best intentions" },
  { weight: 4, category: "A companion or ally is put in harm's way (or the hero, if alone)" },
  { weight: 2, category: "roll_twice" },
]

/** One price for a "no, and" -- or two different ones, on the table's extremes. */
export function pickPrices(rng: Rng = Math.random): OraclePrice[] {
  const strip = ({ category, suggestedTool }: OraclePrice) => ({ category, ...(suggestedTool ? { suggestedTool } : {}) })
  const first = weightedPick(PRICES, p => p.weight, rng)
  if (first.category !== "roll_twice") return [strip(first)]
  const a = weightedPick(PRICES, p => (p.category === "roll_twice" ? 0 : p.weight), rng)
  const b = weightedPick(PRICES, p => (p.category === "roll_twice" || p === a ? 0 : p.weight), rng)
  return [strip(a), strip(b)]
}

export interface OracleAnswerResult extends OracleRoll {
  /** True when the dice picked the likelihood (odds "roll..."), so the player sees it wasn't the DM's call. */
  likelihoodRolled: boolean
  randomEvent?: OracleEvent
  /** On "no, and": what it costs. Use the most obvious consequence first; this is a fallback direction. */
  price?: OraclePrice[]
  /** The campaign's lines and veils, echoed so a random event never crosses them. */
  constraints?: LinesAndVeils
  /** On an event: a ready add_log_entry text, to log once the event is canon. */
  logLine?: string
}

/** Rolls the oracle: the d100 answer, plus a grounded random event on a chaos-gated double and a price on "no, and". */
export function askOracle(odds: OracleOdds, chaos: number, candidates?: OracleCandidates, rng: Rng = Math.random): OracleAnswerResult {
  const { likelihood, rolled } = resolveOracleOdds(odds, rng)
  const result: OracleAnswerResult = { ...oracleResult(Math.floor(rng() * 100) + 1, likelihood, chaos), likelihoodRolled: rolled }
  if (result.answer === "no, and") result.price = pickPrices(rng)
  if (result.eventTriggered) {
    const event = rollOracleEvent(candidates, rng)
    result.randomEvent = event
    // A secret's text stays out of the log, where a recap could leak it.
    const who = event.referent && event.referent.kind !== "secret" ? `${event.referent.name} ` : ""
    result.logLine = `${ORACLE_EVENT_PREFIX} ${who}(${event.focus}) | ${event.spark.verb} / ${event.spark.noun}`
  }
  if ((result.price || result.randomEvent) && candidates?.constraints) result.constraints = candidates.constraints
  return result
}
