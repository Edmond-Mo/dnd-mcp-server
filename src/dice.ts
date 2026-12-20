/** Core dice-rolling mechanics, kept free of MCP/transport concerns so it can be unit-tested directly. */

export class DiceNotationError extends Error {}

export interface ParsedNotation {
  count: number
  sides: number
  modifier: number
}

const NOTATION_RE = /^(\d*)d(\d+)([+-]\d+)?$/i

/** Parses standard dice notation, e.g. "2d6+3", "d20", "4d8-1". */
export function parseNotation(notation: string): ParsedNotation {
  const match = NOTATION_RE.exec(notation.trim())
  if (!match) {
    throw new DiceNotationError(`Invalid dice notation: "${notation}"`)
  }
  const [, countStr, sidesStr, modifierStr] = match
  const count = countStr ? parseInt(countStr, 10) : 1
  const sides = parseInt(sidesStr, 10)
  const modifier = modifierStr ? parseInt(modifierStr, 10) : 0

  if (count < 1 || count > 100) {
    throw new DiceNotationError(
      `Dice count must be between 1 and 100, got ${count}`,
    )
  }
  if (sides < 2 || sides > 1000) {
    throw new DiceNotationError(
      `Die sides must be between 2 and 1000, got ${sides}`,
    )
  }
  if (Math.abs(modifier) > 1000) {
    throw new DiceNotationError(
      `Modifier must be between -1000 and +1000, got ${modifierStr}`,
    )
  }
  return { count, sides, modifier }
}

/** Rolls a single die with the given number of sides. */
export function rollDie(sides: number, rng: Rng = Math.random): number {
  return Math.floor(rng() * sides) + 1
}

export interface RollResult {
  notation: string
  rolls: number[]
  modifier: number
  total: number
}

/** Rolls dice notation (e.g. "3d6+2") and returns the individual rolls plus the total. */
export function rollNotation(notation: string, rng: Rng = Math.random): RollResult {
  const { count, sides, modifier } = parseNotation(notation)
  const rolls = Array.from({ length: count }, () => rollDie(sides, rng))
  const total = rolls.reduce((sum, r) => sum + r, 0) + modifier
  return { notation, rolls, modifier, total }
}

export interface D20RollResult {
  rolls: number[]
  chosen: number
  modifier: number
  total: number
  mode: "normal" | "advantage" | "disadvantage"
  isCriticalHit: boolean
  isCriticalMiss: boolean
}

/** Rolls a d20-based check/attack, honoring advantage/disadvantage (roll twice, keep best/worst). */
export function rollD20({
  modifier = 0,
  advantage = false,
  disadvantage = false,
  critOn = 20,
}: {
  modifier?: number
  advantage?: boolean
  disadvantage?: boolean
  /** Lowest face that counts as a critical hit, e.g. 19 for a Champion's Improved Critical. */
  critOn?: number
}): D20RollResult {
  if (advantage && disadvantage) {
    // They cancel per the 5e rules; treat as a normal roll.
    advantage = false
    disadvantage = false
  }

  const mode = advantage
    ? "advantage"
    : disadvantage
    ? "disadvantage"
    : "normal"
  const rolls = mode === "normal" ? [rollDie(20)] : [rollDie(20), rollDie(20)]
  const chosen =
    mode === "advantage"
      ? Math.max(...rolls)
      : mode === "disadvantage"
      ? Math.min(...rolls)
      : rolls[0]

  return {
    rolls,
    chosen,
    modifier,
    total: chosen + modifier,
    mode,
    isCriticalHit: chosen >= critOn,
    isCriticalMiss: chosen === 1,
  }
}

export interface CheckResult {
  roll: D20RollResult
  dc: number
  success: boolean
}

/** Rolls a d20 check against a target DC (ability check, saving throw, or attack vs. AC). */
export function rollCheck(
  dc: number,
  options: {
    modifier?: number
    advantage?: boolean
    disadvantage?: boolean
    critOn?: number
  } = {},
): CheckResult {
  const roll = rollD20(options)
  return { roll, dc, success: roll.total >= dc }
}

export interface DamageRollResult {
  notation: string
  rolls: number[]
  modifier: number
  critical: boolean
  /** A flat bonus added on top of the notation's own modifier, e.g. an equipped item's damage bonus -- not doubled on a critical hit (only dice are), included in `total` before vulnerable/resistant scaling (5e's ordering: resistance/vulnerability applies to the whole damage total). Defaults to 0. */
  flatBonus: number
  total: number
  /** Set when `total` was scaled after the roll, so summaries can show the pre-scaling sum. */
  scaling?: DamageScaling
}

export type DamageScaling = "resisted" | "vulnerable" | "resisted and vulnerable" | "immune"

/** Zeroes a rolled damage result for an immune target, in place, marking why. */
export function makeImmune(damage: DamageRollResult): DamageRollResult {
  return Object.assign(damage, { total: 0, scaling: "immune" as const })
}

/** Damage notation: dice ("1d6+2") or a fixed amount ("1", as some SRD creatures deal), which has no dice to roll or double. */
export function parseDamageNotation(notation: string): ParsedNotation {
  const fixed = /^\s*(\d+)\s*$/.exec(notation)
  return fixed ? { count: 0, sides: 1, modifier: parseInt(fixed[1], 10) } : parseNotation(notation)
}

/** Rolls damage for an attack; on a critical hit the dice (not the modifier or flatBonus) are rolled twice. */
export function rollDamage(
  notation: string,
  critical: boolean = false,
  vulnerable: boolean = false,
  resistant: boolean = false,
  flatBonus: number = 0,
): DamageRollResult {
  const { count, sides, modifier } = parseDamageNotation(notation)
  const rolls = Array.from({ length: critical ? count * 2 : count }, () =>
    rollDie(sides),
  )
  // A big negative modifier (e.g. "1d4-3") can't deal negative damage.
  const total = Math.max(0, rolls.reduce((sum, r) => sum + r, 0) + modifier + flatBonus)
  // 5e order: resistance halves (round down) first, then vulnerability doubles; both don't cancel.
  const halved = resistant ? Math.floor(total / 2) : total
  const scaling = resistant && vulnerable ? "resisted and vulnerable" : resistant ? "resisted" : vulnerable ? "vulnerable" : undefined
  return { notation, rolls, modifier, critical, flatBonus, total: vulnerable ? halved * 2 : halved, ...(scaling && { scaling }) }
}

export interface AbilityScoreRollResult {
  rolls: number[]
  dropped: number
  kept: number[]
  total: number
}

/** Rolls 4d6 and drops the lowest die, the standard 5e ability score method. */
export function roll4d6DropLowest(): AbilityScoreRollResult {
  const { rolls } = rollNotation("4d6")
  const sorted = [...rolls].sort((a, b) => a - b)
  const [dropped, ...kept] = sorted
  const total = kept.reduce((sum, r) => sum + r, 0)

  return { rolls, dropped, kept, total }
}

/** Picks one entry uniformly at random. Throws on an empty list rather than returning undefined. */
export function uniformPick<T>(entries: T[], rng: Rng = Math.random): T {
  if (entries.length === 0) {
    throw new Error("uniformPick called with no entries.")
  }
  return entries[Math.floor(rng() * entries.length)]
}

/** A random source with Math.random's contract: a float in [0, 1). Injected so picks can be tested deterministically. */
export type Rng = () => number

/** Draws `count` distinct entries (all of them, shuffled, when there are fewer). */
export function pickDistinct<T>(entries: T[], count: number, rng: Rng = Math.random): T[] {
  const pool = [...entries]
  return Array.from({ length: Math.min(count, pool.length) }, () => pool.splice(Math.floor(rng() * pool.length), 1)[0])
}

/** Picks one entry with probability proportional to its weight (non-positive weights never win). Throws if nothing has weight. */
export function weightedPick<T>(entries: T[], weight: (entry: T) => number, rng: Rng = Math.random): T {
  const weights = entries.map(e => Math.max(0, weight(e)))
  const total = weights.reduce((sum, w) => sum + w, 0)
  if (!(total > 0)) {
    throw new Error("weightedPick called with no positively weighted entries.")
  }
  let r = rng() * total
  for (let i = 0; i < entries.length; i++) {
    r -= weights[i]
    if (r < 0) return entries[i]
  }
  // Float rounding when rng() is ~1: fall back to the last entry that can win.
  for (let i = entries.length - 1; i >= 0; i--) if (weights[i] > 0) return entries[i]
  throw new Error("unreachable")
}

/** How likely the answer is to be yes, before the dice. */
export const ORACLE_LIKELIHOODS = ["very_unlikely", "unlikely", "even", "likely", "very_likely"] as const
export type OracleLikelihood = (typeof ORACLE_LIKELIHOODS)[number]

const ORACLE_YES_CHANCE: Record<OracleLikelihood, number> = {
  very_unlikely: 15,
  unlikely: 30,
  even: 50,
  likely: 70,
  very_likely: 85,
}

/** What the oracle tool takes: a likelihood the DM picks, or "roll" to let the dice pick it (optionally leaning one step). */
export const ORACLE_ODDS = [...ORACLE_LIKELIHOODS, "roll", "roll_leaning_yes", "roll_leaning_no"] as const
export type OracleOdds = (typeof ORACLE_ODDS)[number]

// Bell-shaped: "even" most often, the extremes least.
const ROLLED_LIKELIHOOD_WEIGHTS = [1, 2, 3, 2, 1]

/** Resolves odds to a likelihood: a pick passes through; a roll draws from the bell, then a lean moves it one step. */
export function resolveOracleOdds(odds: OracleOdds, rng: Rng = Math.random): { likelihood: OracleLikelihood; rolled: boolean } {
  if ((ORACLE_LIKELIHOODS as readonly string[]).includes(odds)) return { likelihood: odds as OracleLikelihood, rolled: false }
  const indices = ROLLED_LIKELIHOOD_WEIGHTS.map((_, i) => i)
  const shift = odds === "roll_leaning_yes" ? 1 : odds === "roll_leaning_no" ? -1 : 0
  const i = Math.min(4, Math.max(0, weightedPick(indices, i => ROLLED_LIKELIHOOD_WEIGHTS[i], rng) + shift))
  return { likelihood: ORACLE_LIKELIHOODS[i], rolled: true }
}

export type OracleAnswer = "yes, and" | "yes" | "yes, but" | "no, but" | "no" | "no, and"

/** Chaos (1-9) when a campaign hasn't set one: random events fire on chaos% of oracle rolls. */
export const DEFAULT_CHAOS = 5

export interface OracleRoll {
  roll: number
  likelihood: OracleLikelihood
  yesChance: number
  answer: OracleAnswer
  chaos: number
  /** True on doubles (11, 22, ... 99) whose digit is at or under chaos: something else happens too. */
  eventTriggered: boolean
}

/**
 * Answers a yes/no question about the world from a d100, so the dice -- not the DM's wish to
 * please -- decide. Yes at or under the likelihood's chance. Each side splits by distance from that
 * threshold: its outer fifth intensifies the answer ("yes, and" / "no, and"), its fifth nearest the
 * threshold qualifies it ("yes, but" / "no, but"). Doubles whose digit is <= chaos trigger an event,
 * so the event chance is exactly chaos%.
 */
export function oracleResult(roll: number, likelihood: OracleLikelihood, chaos: number = DEFAULT_CHAOS): OracleRoll {
  const yesChance = ORACLE_YES_CHANCE[likelihood]
  const yesFifth = yesChance / 5
  const noFifth = (100 - yesChance) / 5
  const answer: OracleAnswer =
    roll <= yesFifth ? "yes, and"
    : roll <= yesChance - yesFifth ? "yes"
    : roll <= yesChance ? "yes, but"
    : roll <= yesChance + noFifth ? "no, but"
    : roll <= 100 - noFifth ? "no"
    : "no, and"
  const doubleDigit = roll < 100 && roll % 11 === 0 ? roll / 11 : 0
  return { roll, likelihood, yesChance, answer, chaos, eventTriggered: doubleDigit > 0 && doubleDigit <= chaos }
}
