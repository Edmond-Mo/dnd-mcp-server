/**
 * The MacGuffin generator's pure logic (see reports/MacGuffin generator plan.md): rolls a campaign-defining
 * quest object from lore/mcguffin-tables.json -- what it is, what it does and costs, who wants it, what the
 * stories say, where it is, how it ends, and what skill checks reveal. No MCP, storage or campaign writes:
 * addMcGuffinToCampaign (behind generate_mcguffin) puts the result into a Campaign object; saving is the caller's.
 */

import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"
import { DEFAULT_MCGUFFIN_CHANCE, isDefeatedNPC, isFriendly, type Campaign, type CampaignArc, type NPC, type Quest } from "./campaign.js"
import type { Pick as RecentPick } from "./recentPicks.js"
import type { CampaignTone } from "./campaignTone.js"
import { pickDistinct, rollNotation, uniformPick, weightedPick, type Rng } from "./dice.js"
import { listBBEGs } from "./lore.js"
import { listMagicItems2024 } from "./srd2024.js"
import { withinLimits } from "./topics.js"

export const STRENGTHS = ["minor", "major", "legendary", "mythic"] as const
export type Strength = (typeof STRENGTHS)[number]
type Mood = string
type BrakeGroup = "gate" | "meter" | "will" | "pull"
type PowerCell = { spell: string } | { text: string }

interface Form { form: string; detail: string; mood: Mood }
interface Purpose { name: string; truth: string; scale: string; minTier: number }
/** `motive`: a clause that reads after "Also wants X --" ("they see it as ..."); `plural`: the name takes "move", not "moves". */
interface SeekerRow { name: string; goal: string; motive: string; plural: boolean; mood: Mood }
interface Curse { name: string; effect: string; kind: "mechanical" | "story" | "pull"; severity: "minor" | "major" }
interface Twist { name: string; reveal: string; mood: Mood; needs?: { seekerGoal?: string[] }; sets?: { pieces?: number; sentient?: boolean; curseBelievedOnly?: boolean } }
interface PowerDomain extends Record<Strength, PowerCell> { domain: string; mood: Mood }
interface Facet { facet: string; reveals: string; skills: string[]; dcByTier: number[] }

interface McGuffinTables {
  moodsByTone: Record<CampaignTone, Mood[]>
  artifactChance: string
  artifactOn: number
  seekerCount: string
  sentienceChance: number
  curseDCByTier: number[]
  forms: Form[]
  purposes: Purpose[]
  seekers: SeekerRow[]
  curses: Curse[]
  twists: Twist[]
  legendCount: string
  /** `says`: the legend as a character would tell it ({form} is the object); `means`: how it's wrong, for the DM only. */
  distortions: { name: string; says: string; means: string }[]
  truthValues: { value: string; meaning: string }[]
  powerDomains: PowerDomain[]
  limits: string[]
  limitGroups: BrakeGroup[]
  brakeGroups: BrakeGroup[]
  brakes: Record<BrakeGroup, string[]>
  /** `name`: the location's short name; `place`: its description. */
  places: { name: string; place: string; scale: string }[]
  complications: string[]
  endings: string[]
  endingRequirements: string[]
  facets: Facet[]
  falseLegendOnFailBy: number
  clueVehicles: string[]
  sentience: {
    alignment: [number, string][]
    communication: [number, string][]
    senses: string[]
    purposes: { name: string; wants: string }[]
    demands: { name: string; asks: string }[]
    conflictDCBase: number
  }
  growth: { awakenLevelByTier: number[]; exaltLevelByTier: number[]; neglectDays: number }
  progressNeededByTier: number[]
  /** How many recent picks per one-use column the generator skips (across every campaign). */
  recentMemory: number
}

/** The one-use columns the player would notice repeating; their recent picks are skipped when others are left. */
export const ONE_USE_COLUMNS = ["forms", "purposes", "twists", "places", "endings"] as const
export type RecentPicks = Partial<Record<(typeof ONE_USE_COLUMNS)[number], string[]>>

/** A sentient object's persona, from the SRD 5.2 sentient-item rules (CC BY 4.0). */
export interface Sentience {
  int: number
  wis: number
  cha: number
  alignment: string
  communication: string
  senses: string
  purpose: { name: string; wants: string }
  /** What it asks when the bearer fails the conflict save: one of four SRD 5.2 demands. */
  demands: { name: string; asks: string }[]
  /** The bearer's Charisma save against it: 12 + its Charisma modifier. */
  conflictDC: number
}

/** One growth stage: what wakes, what it costs, and when. */
export interface GrowthStage { when: string; gains: string; costs: Curse }

let tables: McGuffinTables | undefined
/** lore/mcguffin-tables.json, read once. */
export function mcguffinTables(): McGuffinTables {
  tables ??= readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/mcguffin-tables.json"))
  return tables!
}

export interface McGuffin {
  /** The party level it was rolled for: its quest's level range starts one below it. */
  partyLevel: number
  tier: number
  /** The object: a table form, or (artifactOn on artifactChance) one of the player's homebrew artifacts. */
  object: { source: "table"; form: string; detail: string } | { source: "artifact"; name: string }
  pieces: number
  sentient: boolean
  sentience?: Sentience
  /** Dormant now; awakened and exalted later. Boon and bane grow together, and the biggest power waits for the end. */
  growth: { stage: "dormant"; now: string; awakened: GrowthStage; exalted: GrowthStage; neglect: string }
  power: {
    domain: string
    strength: Strength
    /** Stronger than the tier usually allows: locked until the object awakens (growth stages, a later stage of the plan). */
    locked: boolean
    limit?: { text: string; group: BrakeGroup }
  } & PowerCell
  /** One brake from a different group than the power's limit, rolled in the same call (every big power has a price). */
  brake: { group: BrakeGroup; text: string }
  curse: Curse & { dc: number; believedOnly: boolean }
  /** Hidden truth: saved as a secret. */
  purpose: Purpose
  twist: Pick<Twist, "name" | "reveal">
  /** `known`: an NPC the campaign already had, cast as this seeker. */
  /** In the order they move: the quest's escalation stages follow it. */
  seekers: { name: string; goal: string; motive: string; plural: boolean; known?: true }[]
  /** What the player hears first; each legend is spread by one of the seekers. */
  legends: { distortion: string; text: string; means: string; truth: string; spreadBy: string }[]
  location: { name: string; place: string; complication: string }
  ending: { method: string; requirement: string }
  /** What studying it reveals, in order; failing by falseLegendOnFailBy or more yields a false legend. */
  facets: { facet: string; reveals: string; skills: string[]; dc: number }[]
  /** Three ways to discover each hidden truth. */
  clues: Record<"purpose" | "twist" | "curse" | "ending", string[]>
}

export interface McGuffinOptions {
  /** The campaign's tone: limits mood-tagged rows to the moods it allows. */
  tone?: CampaignTone
  /** Names of the player's homebrew artifacts (rarity Artifact); empty means the object always comes from the tables. */
  artifacts?: string[]
  /** Recently used one-use rows (see recordPicks), skipped while the column has others left. */
  recent?: RecentPicks
  /** The campaign's NPC names: a seeker row of one of them is not rolled while others are left. */
  npcNames?: string[]
  /** The campaign's line topics: a row tagged with one is never rolled. */
  lineTopics?: string[]
}

/** Rows whose key isn't recent, or all of them if every one is. */
function fresh<T>(rows: T[], key: (row: T) => string, recent: string[] | undefined): T[] {
  const unused = rows.filter(r => !recent?.includes(key(r)))
  return unused.length > 0 ? unused : rows
}

/** This MacGuffin's one-use picks added to the recent ones, keeping the last `recentMemory` of each. */
export function recordPicks(recent: RecentPicks, m: McGuffin): RecentPicks {
  const keep = mcguffinTables().recentMemory
  const picks: Record<(typeof ONE_USE_COLUMNS)[number], string | undefined> = {
    forms: m.object.source === "table" ? m.object.form : undefined,
    purposes: m.purpose.name,
    twists: m.twist.name,
    places: m.location.place,
    endings: m.ending.method,
  }
  return Object.fromEntries(ONE_USE_COLUMNS.map(c => [c, [...(recent[c] ?? []), ...(picks[c] ? [picks[c]!] : [])].slice(-keep)]))
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const tierFor = (partyLevel: number) => (partyLevel <= 4 ? 1 : partyLevel <= 10 ? 2 : partyLevel <= 16 ? 3 : 4)

/**
 * The strength dial: the tier's usual strength, nudged by the higher of two d20s (advantage, so it leans high).
 * 18+ is one step stronger than the tier allows, so that power starts locked; 1-4 is one step weaker. At tier 4,
 * both dice 18+ is mythic with no limit at all.
 */
export function rollStrength(tier: number, rng: Rng): { strength: Strength; locked: boolean; unlimited: boolean } {
  const usual = tier - 1
  const [a, b] = [rollNotation("1d20", rng).total, rollNotation("1d20", rng).total]
  const high = Math.max(a, b)
  const step = high >= 18 ? 1 : high <= 4 ? -1 : 0
  const index = Math.min(3, Math.max(0, usual + step))
  // No limit at all only when both dice land 18+ (about 2%): one high die at tier 4 was 28%, too often for mythic at will.
  return { strength: STRENGTHS[index], locked: index > usual, unlimited: tier === 4 && Math.min(a, b) >= 18 }
}

const cellText = (cell: PowerCell) => ("spell" in cell ? `casts ${cell.spell}` : cell.text)
const roll4d6DropLowest = (rng: Rng) => {
  const dice = Array.from({ length: 4 }, () => rollNotation("1d6", rng).total).sort((a, b) => a - b)
  return dice[1] + dice[2] + dice[3]
}
const byRange = <T>(rows: [number, T][], d100: number) => rows.find(([max]) => d100 <= max)![1]

/** A sentient object's persona: SRD 5.2 sentient-item tables. */
export function rollSentience(rng: Rng): Sentience {
  const s = mcguffinTables().sentience
  const [int, wis, cha] = [roll4d6DropLowest(rng), roll4d6DropLowest(rng), roll4d6DropLowest(rng)]
  return {
    int, wis, cha,
    alignment: byRange(s.alignment, rollNotation("1d100", rng).total),
    communication: byRange(s.communication, rollNotation("1d10", rng).total),
    senses: uniformPick(s.senses, rng),
    purpose: uniformPick(s.purposes, rng),
    demands: s.demands,
    conflictDC: s.conflictDCBase + Math.floor((cha - 10) / 2),
  }
}

/**
 * Growth in three stages. Dormant: the rolled power, or the tier's usual strength while a stronger one is locked.
 * Awakened (a bonded bearer reaches the next tier's level, or the quest reaches stage 3): the locked power, or an
 * extra use; costs a second, minor curse. Exalted (two tiers on, or the quest's last stage): the next strength up,
 * or its limit falls away at mythic; costs a major curse. Unbonded and away too long, it drops back a stage.
 */
export function rollGrowth(tier: number, domain: PowerDomain | undefined, strength: Strength, locked: boolean, curse: Curse, rng: Rng): McGuffin["growth"] {
  const g = mcguffinTables().growth
  const t = mcguffinTables()
  const index = STRENGTHS.indexOf(strength)
  const when = (level: number, stage: string) => (level < 20 || tier < 4 ? `a bonded bearer reaches level ${level}, or the quest reaches ${stage}` : `the quest reaches ${stage}`)
  const otherCurse = (severity: "minor" | "major", not: string[]) => uniformPick(t.curses.filter(c => c.severity === severity && !not.includes(c.name)), rng)
  const second = otherCurse("minor", [curse.name])
  const third = otherCurse("major", [curse.name, second.name])
  const now = !domain
    ? "Only the first of its described powers is awake."
    : locked ? `Only its lesser power: ${cellText(domain[STRENGTHS[index - 1]])}.` : `Its rolled power, at its limit.`
  const awakenedGains = !domain
    ? "The next of its described powers wakes, in the order its description lists them."
    : locked ? `Its full power wakes: ${cellText(domain[strength])}.` : "One more use of its power each limit period."
  const exaltedGains = !domain
    ? "All of its described powers are awake."
    : index < 3 ? `Its power grows: ${cellText(domain[STRENGTHS[index + 1]])}.` : "Its limit falls away."
  return {
    stage: "dormant",
    now,
    awakened: { when: when(g.awakenLevelByTier[tier - 1], "escalation stage 3"), gains: awakenedGains, costs: second },
    exalted: { when: when(g.exaltLevelByTier[tier - 1], "its last escalation stage"), gains: exaltedGains, costs: third },
    neglect: `Left unbonded and away from its bearer for ${g.neglectDays} days, it drops back one stage.`,
  }
}

/** Rolls one MacGuffin for a party of this level. */
export function generateMcGuffin(partyLevel: number, options: McGuffinOptions = {}, rng: Rng = Math.random): McGuffin {
  if (partyLevel < 1 || partyLevel > 20) throw new Error(`partyLevel must be between 1 and 20, got ${partyLevel}.`)
  const t = mcguffinTables()
  const tier = tierFor(partyLevel)
  const moods = options.tone ? new Set(t.moodsByTone[options.tone]) : undefined
  // shortcut: lines only; a veiled MacGuffin row isn't marked offscreen (the composite has no per-row flag) -- the reply's constraints carry the veils.
  const fitting = <T extends { mood: Mood; topics?: string[] }>(rows: T[]) => {
    const allowed = withinLimits(rows, { lineTopics: options.lineTopics })
    return moods ? allowed.filter(r => moods.has(r.mood)) : allowed
  }
  const roll = (notation: string) => rollNotation(notation, rng).total

  const artifacts = options.artifacts ?? []
  const object: McGuffin["object"] =
    artifacts.length > 0 && roll(t.artifactChance) === t.artifactOn
      ? { source: "artifact", name: uniformPick(artifacts, rng) }
      : (({ form, detail }) => ({ source: "table" as const, form, detail }))(uniformPick(fresh(fitting(t.forms), f => f.form, options.recent?.forms), rng))

  const purpose = uniformPick(fresh(t.purposes.filter(p => p.minTier <= tier), p => p.name, options.recent?.purposes), rng)
  // Seekers the campaign already has an NPC of (maybe a dead one) are skipped while enough others are left.
  const count = roll(t.seekerCount)
  const newSeekers = fitting(t.seekers).filter(s => !options.npcNames?.includes(s.name))
  const seekerRows = pickDistinct(newSeekers.length >= count ? newSeekers : fitting(t.seekers), count, rng)
  const seekers = seekerRows.map(s => ({ name: s.name, goal: s.goal, motive: s.motive, plural: s.plural }))
  // A twist whose needs the seekers don't meet is rerolled (e.g. "the villain is right" needs someone who wants it gone).
  // Sentience is rolled first and the "sentient" twist kept for objects that already are, so the share stays sentienceChance.
  const sentient = rng() < t.sentienceChance
  const twists = fitting(t.twists).filter(w => (!w.needs?.seekerGoal || seekers.some(s => w.needs!.seekerGoal!.includes(s.goal))) && (!w.sets?.sentient || sentient))
  const twist = uniformPick(fresh(twists, w => w.name, options.recent?.twists), rng)

  const domain = uniformPick(fitting(t.powerDomains), rng)
  const rolled = rollStrength(tier, rng)
  // An artifact keeps its own powers: they are artifact-strong, so they start dormant below tier 4.
  const { strength, locked, unlimited } = object.source === "artifact" ? { strength: "mythic" as const, locked: tier < 4, unlimited: false } : rolled
  const limitIndex = unlimited ? undefined : Math.floor(rng() * t.limits.length)
  const limit = limitIndex === undefined ? undefined : { text: t.limits[limitIndex], group: t.limitGroups[limitIndex] }
  const brakeGroup = uniformPick(t.brakeGroups.filter(g => g !== limit?.group), rng)
  // The curse follows the power: a minor power carries a minor curse, a major one either, legendary and up a major one.
  const level = STRENGTHS.indexOf(strength)
  const curseRow = uniformPick(t.curses.filter(c => (level === 0 ? c.severity === "minor" : level >= 2 ? c.severity === "major" : true)), rng)
  const growth = rollGrowth(tier, object.source === "artifact" ? undefined : domain, strength, locked, curseRow, rng)

  const legends = pickDistinct(t.distortions, roll(t.legendCount), rng).map(distortion => {
    const truth = uniformPick(t.truthValues, rng)
    return {
      distortion: distortion.name,
      text: capitalize(distortion.says.replace("{form}", object.source === "table" ? object.form.replace(/^an? /i, "the ") : object.name)),
      // A legend that rolled true isn't wrong at all, whatever kind of story it sounds like.
      means: truth.value === "true" ? `It sounds like a tall tale, but it's true. ${truth.meaning}` : distortion.means,
      truth: truth.value,
      spreadBy: uniformPick(seekers, rng).name,
    }
  })
  const { name: placeName, place } = uniformPick(fresh(t.places, p => p.place, options.recent?.places), rng)
  const location = { name: placeName, place, complication: uniformPick(t.complications, rng) }
  const ending = { method: uniformPick(fresh(t.endings, e => e, options.recent?.endings), rng), requirement: uniformPick(t.endingRequirements, rng) }
  const clue = () => pickDistinct(t.clueVehicles, 3, rng)

  return {
    partyLevel,
    tier,
    object,
    pieces: twist.sets?.pieces ?? 1,
    sentient,
    ...(sentient && { sentience: rollSentience(rng) }),
    growth,
    power: object.source === "artifact"
      ? { domain: "Its own powers", strength, locked, text: "The powers its own description gives.", ...(limit && { limit }) }
      : { domain: domain.domain, strength, locked, ...domain[strength], ...(limit && { limit }) },
    brake: { group: brakeGroup, text: uniformPick(t.brakes[brakeGroup], rng) },
    curse: { ...curseRow, dc: t.curseDCByTier[tier - 1], believedOnly: twist.sets?.curseBelievedOnly === true },
    purpose,
    twist: { name: twist.name, reveal: twist.reveal },
    seekers,
    legends,
    location,
    ending,
    facets: t.facets.map(f => ({ facet: f.facet, reveals: f.reveals, skills: f.skills, dc: f.dcByTier[tier - 1] })),
    clues: { purpose: clue(), twist: clue(), curse: clue(), ending: clue() },
  }
}

/** How each kind of seeker moves in its turn, after "moves"/"move": the quest's escalation stages are built from these. */
const SEEKER_MOVES: Record<string, string> = {
  possess: "to seize it",
  destroy: "to destroy it",
  use: "to take it and use it",
  sell: "to sell it to the highest bidder",
  hide: "to lock it away where no one will find it",
  study: "to carry it off for study",
}

/** The name the object goes by in the campaign: "The shard of stained glass", or an artifact's own name. */
export function mcguffinName(m: McGuffin): string {
  return m.object.source === "artifact" ? m.object.name : `The ${m.object.form.replace(/^an? /i, "")}`
}

/** The object as a sentence names it: "the shard of stained glass", or an artifact's own name. */
const objectPhrase = (m: McGuffin) => (m.object.source === "table" ? m.object.form.replace(/^an? /i, "the ") : m.object.name)

/** Each active villain's quest, with its circle: the villain and its lore lieutenants. */
export function villainCircles(quests: Quest[]): { quest: string; names: string[] }[] {
  return quests
    .filter(q => q.status === "active" && q.kind === "villain" && q.villain)
    .map(q => ({ quest: q.name, names: [q.villain!, ...(listBBEGs().find(b => b.name === q.villain)?.minions ?? [])] }))
}

/**
 * 1 in 3 seekers is someone the campaign already knows, keeping the rolled goal and motive, so the object pulls the
 * story together instead of starting a parallel one. Only NPCs who aren't friendly, defeated, a calamity or already seeking
 * another active MacGuffin are cast, and an active villain or one of its lieutenants is three times as likely as anyone else.
 */
export function castExistingSeekers(m: McGuffin, npcs: NPC[], quests: Quest[], rng: Rng = Math.random): McGuffin {
  const circle = new Set(villainCircles(quests).flatMap(c => c.names))
  // A seeker's stage starts with its name (see mcguffinArc); stage 1 is "Word of it spreads".
  const seeking = quests.filter(q => q.status === "active" && q.kind === "mcguffin").flatMap(q => q.escalationStages?.slice(1) ?? [])
  // A calamity has no wants to cast: it can't seek an object, whatever its NPC record's disposition says.
  const calamities = new Set(listBBEGs().filter(b => b.archetype === "calamity").map(b => b.name))
  const unused = npcs
    .filter(n => !calamities.has(n.name) && !isFriendly(n.disposition) && !isDefeatedNPC(n) && !seeking.some(s => s.startsWith(`${n.name} `)))
    .map(n => n.name)
  const seekers = m.seekers.map(s => {
    if (unused.length === 0 || rng() >= 1 / 3) return s
    const name = weightedPick(unused, n => (circle.has(n) ? 3 : 1), rng)
    unused.splice(unused.indexOf(name), 1)
    return { ...s, name, plural: false, known: true as const }
  })
  const renamed = new Map(m.seekers.map((s, i) => [s.name, seekers[i].name]))
  return { ...m, seekers, legends: m.legends.map(l => ({ ...l, spreadBy: renamed.get(l.spreadBy) ?? l.spreadBy })) }
}

/**
 * The public line: what the player can see of the object, never a secret. The legends stay out: the DM voices each
 * one in the world, through the seeker who spreads it, when the party meets them.
 */
export function mcguffinLine(m: McGuffin): string {
  return `MacGuffin: ${m.object.source === "table" ? `${m.object.form}. ${m.object.detail}` : m.object.name}`
}

const sentienceText = (s: Sentience) =>
  `It is sentient: Int ${s.int}, Wis ${s.wis}, Cha ${s.cha}, ${s.alignment}. ${s.communication} ${s.senses} It wants ${s.purpose.wants.charAt(0).toLowerCase()}${s.purpose.wants.slice(1)} (${s.purpose.name}). ` +
  `When its bearer acts against that, they make a Charisma save, DC ${s.conflictDC}; on a failure it makes one demand (${s.demands.map(d => d.name).join(", ")}), ` +
  `and if refused it can withhold its powers or try to take control (Charmed for 1d12 hours, once per dawn). The player decides how their character answers.`

/** What draws trouble to it, if anything: a pull brake, or a curse of the pull kind. */
const pullOf = (m: McGuffin) => (m.brake.group === "pull" ? m.brake.text : m.curse.kind === "pull" && !m.curse.believedOnly ? m.curse.effect : undefined)

const powerText = (p: McGuffin["power"]) =>
  `${"spell" in p ? `casts ${p.spell}` : p.text} (${p.strength}${p.locked ? ", locked until it awakens" : ""}; ${p.limit ? p.limit.text : "no limit"})`

/**
 * The MacGuffin as a campaign arc: an active quest (notes the DM reads: object, where it is, power, brake, curse,
 * what study reveals; escalation stages from the seekers in the order they move, the awakening at stage 3 and the
 * exalting at the last), the seekers as NPCs (new ones only),
 * where it is as a location, and the hidden truths as secrets, each with its three clues.
 */
export function mcguffinArc(m: McGuffin, questName: string): CampaignArc {
  const t = mcguffinTables()
  const curse = `${m.curse.name}: ${m.curse.effect} (DC ${m.curse.dc}, ${m.curse.kind}${m.curse.believedOnly ? "; only believed in, not real" : ""})`
  const notes = [
    m.object.source === "table" ? `${m.object.form}: ${m.object.detail}` : `${m.object.name} (a homebrew artifact; its own description applies)`,
    `Where it is: ${m.location.place}. ${m.location.complication}`,
    ...(m.pieces > 1 ? [`It is in ${m.pieces} pieces.`] : []),
    `Power when bonded: ${powerText(m.power)}. Brake (${m.brake.group}): ${m.brake.text}`,
    ...(m.sentience ? [sentienceText(m.sentience)] : []),
    `Growth: dormant now (${m.growth.now}) Awakened when ${m.growth.awakened.when}: ${m.growth.awakened.gains} Costs: ${m.growth.awakened.costs.name} (${m.growth.awakened.costs.effect}) Exalted when ${m.growth.exalted.when}: ${m.growth.exalted.gains} Costs: ${m.growth.exalted.costs.name} (${m.growth.exalted.costs.effect}) ${m.growth.neglect}`,
    `Seekers, in the order they move: ${m.seekers.map(s => `${s.name} (${s.goal})`).join("; ")}.`,
    `Legends to voice in the world, through whoever spreads them: ${m.legends.map(l => `"${l.text}" (spread by ${l.spreadBy}; ${l.truth}: ${l.means})`).join("; ")}.`,
    `Study reveals, in order: ${m.facets.map(f => `${f.facet} (${f.skills.join(" or ")} DC ${f.dc})`).join(", ")}. Failing by ${t.falseLegendOnFailBy}+ gives a false legend.`,
    `A decisive end (claiming it, destroying it, losing it for good) needs ${t.progressNeededByTier[m.tier - 1]} milestones first: mark one with upsert_quest milestone: true each time the party makes real headway.`,
    ...(pullOf(m) ? ["It draws trouble: while this quest is active, wandering fights come more often."] : []),
    "Tell the player a cost exists before they bond with it; bonding is their choice.",
  ].join("\n")
  const clues = (list: string[]) => ` Clues: ${list.join("; ")}.`
  const wakes = (verb: string, g: GrowthStage) => ` ${questName} ${verb}: ${g.gains} New curse: ${g.costs.name} (${g.costs.effect})`
  const stages = ["Word of it spreads: every seeker starts looking.", ...m.seekers.map(s => `${s.name} ${s.plural ? "move" : "moves"} ${SEEKER_MOVES[s.goal] ?? "to take it"}.`)]
  // The growth triggers are stage 3 and the last stage, so the escalation reply carries the change.
  stages[2] += wakes("awakens", m.growth.awakened)
  stages[stages.length - 1] += wakes("is exalted", m.growth.exalted)
  return {
    quest: {
      name: questName,
      status: "active",
      notes,
      villain: m.seekers[0].name,
      kind: "mcguffin",
      // Stage k+1 opens at min + k * span / stages, so starting one level below the roll lets stage 2 open now.
      levelRange: [Math.max(1, m.partyLevel - 1), Math.min(20, m.partyLevel + 3)],
      progress: { marked: 0, needed: t.progressNeededByTier[m.tier - 1] },
      ...(pullOf(m) && { pull: pullOf(m) }),
      escalationStage: 1,
      escalationStages: stages,
    },
    npcs: m.seekers
      .filter(s => !s.known)
      .map(s => ({ name: s.name, description: `${capitalize(s.motive)}. Seeks ${questName}.`, disposition: "wary", motive: `${capitalize(s.motive)}.` })),
    locations: [{ name: m.location.name, description: `${m.location.place}.`, notes: `Where ${questName} is. ${m.location.complication}` }],
    secrets: [
      `${questName} -- true purpose (${m.purpose.name}): ${m.purpose.truth}${clues(m.clues.purpose)}`,
      `${questName} -- twist (${m.twist.name}): ${m.twist.reveal}${clues(m.clues.twist)}`,
      `${questName} -- its cost: ${curse}${clues(m.clues.curse)}`,
      `${questName} -- how it ends: ${m.ending.method} ${m.ending.requirement}${clues(m.clues.ending)}`,
    ],
  }
}

/**
 * Rolls a MacGuffin into a campaign: names it uniquely, casts known NPCs as seekers (each gains the want in its
 * motive), ties the quest to a villain's when the villain or a lieutenant is cast, adds the arc and logs it.
 */
/** The player's homebrew artifacts, which a MacGuffin is 1 time in 6. */
export const homebrewArtifacts = () => listMagicItems2024().filter(i => i.homebrew && i.rarity === "Artifact").map(i => i.name)

/** This MacGuffin's one-use picks as recentPicks.ts entries (tables "mcguffin.forms", ...), the same memory recordPicks keeps. */
export function mcguffinPicks(m: McGuffin): RecentPick[] {
  const keep = mcguffinTables().recentMemory
  const recorded = recordPicks({}, m)
  return ONE_USE_COLUMNS.flatMap(c => (recorded[c] ?? []).map(value => ({ table: `mcguffin.${c}`, value, keep })))
}

/**
 * A new arc's MacGuffin roll (start_campaign, and each successor threat): with no MacGuffin quest still active, the campaign's
 * mcguffinChance decides whether the arc gets one; if so it is generated and added in the same write, partOf the arc's quest.
 * One roll per arc, never a reroll. `recent` is the "mcguffin" section of recentPicks; `picks` are for the caller to remember once saved.
 */
export function rollArcMcGuffin(
  campaign: Campaign,
  arcQuest: string,
  partyLevel: number,
  options: { recent?: RecentPicks } = {},
  rng: Rng = Math.random,
): { chance: number; rolled: boolean; open?: string; quest?: string; line?: string; picks: RecentPick[] } {
  const chance = campaign.mcguffinChance ?? DEFAULT_MCGUFFIN_CHANCE
  const open = campaign.quests.find(q => q.kind === "mcguffin" && q.status === "active")
  if (open) return { chance, rolled: false, open: open.name, picks: [] }
  if (!(rng() < chance)) return { chance, rolled: false, picks: [] }
  const rolled = generateMcGuffin(Math.min(20, Math.max(1, Math.round(partyLevel))), {
    tone: campaign.tone, artifacts: homebrewArtifacts(), recent: options.recent, npcNames: campaign.npcs.map(n => n.name), lineTopics: campaign.linesAndVeils?.lineTopics,
  }, rng)
  const { mcguffin, quest } = addMcGuffinToCampaign(campaign, rolled, rng)
  campaign.updateQuest(quest, { partOf: arcQuest })
  return { chance, rolled: true, quest, line: mcguffinLine(mcguffin), picks: mcguffinPicks(mcguffin) }
}

export function addMcGuffinToCampaign(campaign: Campaign, m: McGuffin, rng: Rng = Math.random): { mcguffin: McGuffin; quest: string } {
  const cast = castExistingSeekers(m, campaign.npcs, campaign.quests, rng)
  const base = mcguffinName(cast)
  let quest = base
  for (let n = 2; campaign.quests.some(q => q.name === quest); n++) quest = `${base} (${n})`
  const arc = mcguffinArc(cast, quest)
  const known = cast.seekers.filter(s => s.known)
  const parent = villainCircles(campaign.quests).find(c => known.some(s => c.names.includes(s.name)))
  if (parent) arc.quest.partOf = parent.quest
  campaign.addArc(arc)
  for (const s of known) {
    const npc = campaign.npcs.find(n => n.name === s.name)!
    // The row's motive describes the row's own people ("they are night traders..."): a known NPC keeps only the goal.
    const want = `Also wants ${objectPhrase(cast)} -- ${SEEKER_MOVES[s.goal] ?? "to take it"}.`
    campaign.updateNPC(s.name, { motive: npc.motive ? `${npc.motive} ${want}` : want })
  }
  campaign.addLogEntry(`MacGuffin rolled: ${quest}. ${cast.seekers.length} seekers want it.`)
  return { mcguffin: cast, quest }
}
