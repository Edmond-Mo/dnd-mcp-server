/**
 * Keeps the story moving: an encounter check's "thread" result advances an active threat's escalation
 * (threats take turns, spaced by checks and at most one stage a session), and when no threat is left rolls a
 * successor -- a surviving lieutenant taking up the plan, a new villain or calamity from lore/bbegs.json,
 * a consequence of the victory from lore/aftermath.json, or, if the villain won, the shape of their
 * victory (aftermath.json's villainWon) -- and adds it to the campaign. runEncounterCheck ties this to
 * encounterClock.ts. No MCP/transport imports.
 */

import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"
import { type Campaign, type CampaignArc, type LinesAndVeils, type Quest, campaignConstraints, isActiveThreat, isDefeatedNPC, questPull, wanderersFor } from "./campaign.js"
import { levelRangeForCR, villainArc } from "./campaignSeed.js"
import { uniformPick, weightedPick, type Rng } from "./dice.js"
import { npcPicks } from "./randomTables.js"
import { byMood, checkForEncounter, encounterTableSize, loreTableSize, newClock, type EncounterCheck } from "./encounterClock.js"
import { findQuestHook, listBBEGs, type LoreBBEG } from "./lore.js"
import { findMonster } from "./srd.js"
import { mcguffinTables, rollArcMcGuffin } from "./mcguffin.js"
import { keepFor, section, type Pick, type RecentPicks } from "./recentPicks.js"
import { withinLimits } from "./topics.js"

export type ThreadResult =
  | { kind: "escalation"; quest: string; stage: number; stages: number; text: string; guidance: string }
  | { kind: "gathering"; quest: string; text: string; guidance: string }
  | { kind: "climax"; quest: string; text: string; guidance: string }
  | {
      kind: "new_threat"; source: "lieutenant" | "villain" | "aftermath" | "villain_won"; quest: string; villain?: string; text: string; offscreen?: true; guidance: string
      /** The new arc's MacGuffin roll (rollArcMcGuffin); `picks` are for recentPicks.ts and never reach the reply (withoutPicks). */
      mcguffin?: { chance: number; rolled: boolean; open?: string; quest?: string; line?: string; picks: Pick[] }
    }

interface Aftermath {
  name: string
  description: string
  escalation: string[]
  mood: string
  topics?: string[]
  offscreen?: true
}

let aftermaths: { aftermath: Aftermath[]; villainWon: Aftermath[] } | undefined
function aftermathTables() {
  aftermaths ??= readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/aftermath.json"))
  return aftermaths!
}

/** Rows whose key wasn't picked recently, or all of them if every one was. */
function notRecent<T>(rows: T[], key: (row: T) => string, recent: string[] | undefined): T[] {
  const fresh = rows.filter(r => !recent?.includes(key(r)))
  return fresh.length ? fresh : rows
}

/** The moods the campaign's tone allows (undefined: any). */
const toneMoods = (campaign: Campaign) => (campaign.tone ? mcguffinTables().moodsByTone[campaign.tone] : undefined)

/** The lore villain whose hook quest this is, if any. */
function villainOf(quest: Quest): LoreBBEG | undefined {
  return listBBEGs().find(b => b.hook === quest.name || findQuestHook(b.hook).name === quest.name)
}

const atLast = (q: Quest) => (q.escalationStage ?? 1) >= q.escalationStages!.length

/** What holds a threat back; both on in play, switchable for scripts/simulatePacing.ts. Not a user setting. */
export interface ThreatBrakes {
  /** A threat's moves are spaced by encounter checks. */
  spacing: boolean
  /** A threat moves at most one stage per session. */
  sessionCap: boolean
}
export const ALL_BRAKES: ThreatBrakes = { spacing: true, sessionCap: true }

/** Encounter checks that must pass between two moves of one threat: more early on, fewer once its next move is the last stage or the climax. */
export const SPACING_EARLY = 2
export const SPACING_LATE = 1
const spacingFor = (q: Quest) => ((q.escalationStage ?? 1) >= q.escalationStages!.length - 1 ? SPACING_LATE : SPACING_EARLY)

/**
 * A story-thread result. Threats take turns: the one that moved least recently goes (a quest and its partOf
 * children share a turn), moving a stage on, or coming to a head once at its last stage. While every threat is held
 * (moved within the spacing or already this session), the least-foreshadowed one gives a gathering thread (nothing else
 * changes), at most twice per stage. With no threat active, a successor joins the campaign; with every active threat
 * past its climax or out of gathering threads, undefined (nothing to tell). Every change is logged.
 */
export function advanceThreats(
  campaign: Campaign,
  partyLevels: number[],
  rng: Rng = Math.random,
  recent: RecentPicks = {},
  brakes: ThreatBrakes = ALL_BRAKES,
): ThreadResult | undefined {
  const active = campaign.quests.filter(isActiveThreat)
  if (active.length === 0) return rollSuccessor(campaign, partyLevels, rng, recent)
  const names = new Set(active.map(q => q.name))
  const slot = (q: Quest) => (q.partOf && names.has(q.partOf) ? q.partOf : q.name)
  const moved = (q: Quest) => q.lastAdvanced ?? 0
  const slotMoved = (q: Quest) => Math.max(...active.filter(o => slot(o) === slot(q)).map(moved))
  // Least recently moved slot first, then the member within it; ties keep the quests' order.
  const next = (qs: Quest[]) => qs.reduce((a, b) => (slotMoved(b) < slotMoved(a) || (slotMoved(b) === slotMoved(a) && moved(b) < moved(a)) ? b : a))
  const waiting = active.filter(q => !q.climaxed)
  if (waiting.length === 0) return undefined
  const now = campaign.encounterClock?.checks ?? 0
  const held = (q: Quest) =>
    (brakes.spacing && q.movedAtCheck !== undefined && now - q.movedAtCheck <= spacingFor(q)) ||
    (brakes.sessionCap && !!q.movedThisSession)
  const ready = waiting.filter(q => !held(q))
  if (ready.length === 0) {
    const shown = (q: Quest) => q.signsShown ?? 0
    const fewest = Math.min(...waiting.map(shown))
    const quest = next(waiting.filter(q => shown(q) === fewest))
    if (fewest >= 2) return undefined
    campaign.updateQuest(quest.name, { signsShown: fewest + 1 })
    return {
      kind: "gathering", quest: quest.name, text: quest.escalationStages![quest.escalationStage ?? 1],
      guidance: "This hasn't happened yet: the threat is gathering. Foreshadow it -- a rumor, an omen, a sign on the road -- without moving it on.",
    }
  }
  const quest = next(ready)
  const lastAdvanced = 1 + Math.max(0, ...campaign.quests.map(moved))
  const stages = quest.escalationStages!.length
  if (atLast(quest)) {
    const text = quest.escalationStages!.at(-1)!
    campaign.updateQuest(quest.name, { climaxed: true, lastAdvanced, movedAtCheck: now, movedThisSession: true })
    campaign.addLogEntry(`Threat came to a head: ${quest.name}: ${text}`)
    return { kind: "climax", quest: quest.name, text, guidance: "The threat has run its course and acts now. Bring it to the party's door this session. When the party settles it, set it with upsert_quest status: completed (or failed); the next story thread brings what follows." }
  }
  const stage = (quest.escalationStage ?? 1) + 1
  const text = quest.escalationStages![stage - 1]
  campaign.updateQuest(quest.name, { escalationStage: stage, lastAdvanced, movedAtCheck: now, movedThisSession: true })
  campaign.addLogEntry(`Threat advanced: ${quest.name} ${stage}/${stages}: ${text}`)
  return {
    kind: "escalation", quest: quest.name, stage, stages, text,
    guidance: "This has now happened off-screen. Let the party feel it soon -- news, refugees, a changed place, a nervous NPC -- not as a lecture.",
  }
}

function rollSuccessor(campaign: Campaign, partyLevels: number[], rng: Rng, recent: RecentPicks): ThreadResult {
  // Rows of the campaign's tone first, then ones no campaign used lately.
  const pickRow = (rows: Aftermath[], table: string) => uniformPick(notRecent(byMood(rows, toneMoods(campaign)), a => a.name, recent[table]), rng)
  // Only a beaten villain has fallen: a claimed MacGuffin or a settled aftermath leaves no power behind.
  const finished = campaign.quests.filter(q => q.kind === "villain" && q.escalationStages?.length)
  const fallen = finished.filter(q => q.status === "completed").map(q => {
    const villain = villainOf(q)
    return { quest: q, villain, name: q.villain ?? villain?.name }
  })
  const questNames = new Set(campaign.quests.map(q => q.name))
  const npcNames = new Set(campaign.npcs.map(n => n.name))
  const topLevel = Math.max(...partyLevels)
  // A threat with no CR to read is met from where the party stands now.
  const fromHere: [number, number] = [topLevel, Math.min(20, topLevel + 4)]
  const fill = (text: string, who: string) => text.replaceAll("{villain}", who)

  type Source = "lieutenant" | "villain" | "aftermath" | "villain_won"
  type Option = { weight: number; build: () => { arc: CampaignArc; source: Source; villain?: string; offscreen?: true } }
  const options: Option[] = []

  // A villain who won (the quest failed) and hasn't had a sequel yet: their victory is the next threat, and nothing else.
  const winners = finished.filter(q => q.status === "failed" && !campaign.quests.some(o => o !== q && o.kind === "villain" && o.villain === q.villain))
  const limits = campaign.linesAndVeils
  const won = withinLimits(aftermathTables().villainWon, limits).filter(a => !questNames.has(a.name))
  const villainWon = winners.length > 0 && won.length > 0
  if (villainWon) {
    options.push({
      weight: 1,
      build: () => {
        const a = pickRow(won, "villainWon")
        const who = uniformPick(winners, rng).villain!
        return {
          source: "villain_won",
          villain: who,
          ...(a.offscreen ? { offscreen: a.offscreen } : {}),
          arc: {
            npcs: [],
            locations: [],
            quest: { name: a.name, status: "active", notes: fill(a.description, who), escalationStages: a.escalation.map(t => fill(t, who)), escalationStage: 1, villain: who, kind: "villain", levelRange: fromHere },
            secrets: [],
          },
        }
      },
    })
  }

  // A lieutenant who outlived their master picks up the stages the master never reached.
  const heirs = fallen.flatMap(({ quest, villain }) => {
    const remaining = quest.escalationStages!.slice(quest.escalationStage ?? 1)
    if (!villain || remaining.length === 0) return []
    return campaign.npcs
      // end_encounter marks a fallen NPC only in lastSeen ("Defeated in the party's last encounter.").
      .filter(n => villain.minions.includes(n.name) && !isDefeatedNPC(n))
      .map(n => ({ heir: n.name, villain, remaining, statBlock: n.statBlock }))
      .filter(h => !questNames.has(`${h.heir}'s Inheritance`))
  })
  if (heirs.length > 0 && !villainWon) {
    options.push({
      weight: 2,
      build: () => {
        const { heir, villain, remaining, statBlock } = uniformPick(heirs, rng)
        let levelRange = fromHere
        // A DM-written statBlock may name no SRD monster (findMonster throws): met from here, then.
        try { if (statBlock) levelRange = levelRangeForCR((findMonster(statBlock) as { challenge_rating: number }).challenge_rating) } catch {}
        const name = `${heir}'s Inheritance`
        return {
          source: "lieutenant",
          villain: heir,
          arc: {
            npcs: [],
            locations: [],
            quest: { name, status: "active", notes: `${heir} survived ${villain.name}'s fall and means to finish the work.`, escalationStages: remaining, escalationStage: 1, villain: heir, kind: "villain", levelRange },
            secrets: [`${heir} is carrying out ${villain.name}'s plan: ${villain.trueGoal}`],
          },
        }
      },
    })
  }

  // A new villain or calamity of the campaign's tone (any tone if none is left), unused and not far above the party.
  const fits = (b: LoreBBEG) =>
    !npcNames.has(b.name) && !questNames.has(findQuestHook(b.hook).name) &&
    (b.archetype === "calamity" || !b.statBlock || (findMonster(b.statBlock) as { challenge_rating: number }).challenge_rating <= topLevel + 5)
  const unused = listBBEGs().filter(fits)
  const villains = campaign.tone && unused.some(b => b.tone === campaign.tone) ? unused.filter(b => b.tone === campaign.tone) : unused
  if (villains.length > 0 && !villainWon) {
    options.push({
      weight: 2,
      build: () => {
        const b = uniformPick(notRecent(villains, v => v.name, recent.villains), rng)
        const arc = villainArc(b, campaign.npcs)
        return { source: "villain", villain: b.name, arc: { ...arc, quest: { ...arc.quest, levelRange: arc.quest.levelRange ?? fromHere } } }
      },
    })
  }

  // The victory's own fallout, named after whoever fell.
  const fresh = withinLimits(aftermathTables().aftermath, limits).filter(a => !questNames.has(a.name))
  if (fallen.length > 0 && fresh.length > 0 && !villainWon) {
    options.push({
      weight: 2,
      build: () => {
        const a = pickRow(fresh, "aftermath")
        // Build on someone who fell, not on an earlier aftermath ("With the power behind \"The Empty Seat\" gone...").
        const named = fallen.filter(f => f.name)
        const { quest, name: who } = uniformPick(named.length ? named : fallen, rng)
        const byName = (text: string) => fill(text, who ?? `the power behind "${quest.name}"`)
        return {
          source: "aftermath",
          ...(a.offscreen ? { offscreen: a.offscreen } : {}),
          arc: { npcs: [], locations: [], quest: { name: a.name, status: "active", notes: byName(a.description), escalationStages: a.escalation.map(byName), escalationStage: 1, kind: "aftermath", levelRange: fromHere }, secrets: [] },
        }
      },
    })
  }

  if (options.length === 0) throw new Error("No successor threat is left to roll: every villain and aftermath is used. Add one with upsert_quest (with escalationStages).")
  const { arc, source, villain, offscreen } = weightedPick(options, o => o.weight, rng).build()
  campaign.addArc(arc)
  campaign.addLogEntry(`New threat: ${arc.quest.name}`)
  const averageLevel = partyLevels.reduce((sum, l) => sum + l, 0) / partyLevels.length
  const mcguffin = rollArcMcGuffin(campaign, arc.quest.name, averageLevel, { recent: section(recent, "mcguffin") }, rng)
  return {
    kind: "new_threat", source, quest: arc.quest.name, ...(villain ? { villain } : {}), ...(offscreen ? { offscreen } : {}), text: arc.quest.escalationStages![0], mcguffin,
    guidance: "A new threat has begun off-screen at stage 1. Seed it soon as a rumor, a sign or a stranger's story; don't reveal its secret.",
  }
}

interface CampaignEncounterCheck extends EncounterCheck {
  thread?: ThreadResult
  /** The campaign's lines and veils, when set: what any result must respect. */
  constraints?: LinesAndVeils
}

/** encounter_check: roll the campaign's clock, resolve a story thread against the campaign, and keep the new clock on it. */
export function runEncounterCheck(
  campaign: Campaign,
  partyLevels: number[],
  options: { type?: string; location?: string; recent?: RecentPicks; brakes?: ThreatBrakes } = {},
  rng: Rng = Math.random,
): CampaignEncounterCheck {
  const { type, location, recent = {}, brakes } = options
  const wanderers = wanderersFor(campaign, location)
  const known = [...campaign.namesInPlay(), ...campaign.quests.map(q => q.name)]
  const check = checkForEncounter(campaign.encounterClock ?? newClock(), partyLevels, { type, wanderers, pull: questPull(campaign), moods: toneMoods(campaign), limits: campaign.linesAndVeils, recent, known }, rng)
  campaign.encounterClock = check.clock
  const constraints = campaignConstraints(campaign)
  const withLimits = constraints ? { ...check, constraints } : check
  if (check.outcome !== "thread") return withLimits
  const thread = advanceThreats(campaign, partyLevels, rng, recent, brakes)
  // Every threat has had its climax or its gathering threads: nothing stirs.
  return thread ? { ...withLimits, thread } : { ...withLimits, outcome: "quiet" }
}

/** What an encounter check picked from a cross-campaign table, for recentPicks.ts to remember. */
export function encounterCheckPicks(check: CampaignEncounterCheck): Pick[] {
  if (check.stranger) return npcPicks(check.stranger)
  if (check.loreNpc) return [{ table: "loreNpcs", value: check.loreNpc.name, keep: keepFor(loreTableSize("loreNpcs")) }]
  if ((check.outcome === "hazard" || check.outcome === "discovery") && check.prompt) {
    const table = check.outcome === "hazard" ? "hazards" : "discoveries"
    const lead = check.leadsTo ? [{ table: "loreLeads", value: check.leadsTo.name, keep: keepFor(loreTableSize("loreLeads")) }] : []
    return [{ table, value: check.prompt, keep: keepFor(encounterTableSize(table)) }, ...lead]
  }
  const t = check.thread
  if (t?.kind !== "new_threat") return []
  const mcguffin = t.mcguffin?.picks ?? []
  if (t.source === "villain") return [{ table: "villains", value: t.villain!, keep: keepFor(listBBEGs().length) }, ...mcguffin]
  if (t.source === "aftermath") return [{ table: "aftermath", value: t.quest, keep: keepFor(aftermathTables().aftermath.length) }, ...mcguffin]
  if (t.source === "villain_won") return [{ table: "villainWon", value: t.quest, keep: keepFor(aftermathTables().villainWon.length) }, ...mcguffin]
  return mcguffin
}

/** The check as the DM sees it: a new arc's MacGuffin picks (hidden truths among them) stay out of the reply. */
export function withoutPicks(check: CampaignEncounterCheck): CampaignEncounterCheck {
  if (check.thread?.kind !== "new_threat" || !check.thread.mcguffin) return check
  const thread = check.thread
  const { picks: _picks, ...mcguffin } = thread.mcguffin!
  return { ...check, thread: { ...thread, mcguffin: mcguffin as typeof thread.mcguffin } }
}
