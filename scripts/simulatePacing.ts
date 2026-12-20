/**
 * Pacing simulation for the threat brakes and server-paid XP (reports/Narrative cohesion plan.md, steps 5-6;
 * the model is fixed in the requirements' R2.6.1b, the pass bar in R2.7). Plays seeded campaigns session by
 * session through the real code -- runEncounterCheck, awardXP, questXP, Character.canLevelUp/levelUp -- under
 * three setups, and prints the pace and the bar. Not part of the build: run with `npx tsx scripts/simulatePacing.ts [runs]`.
 * The level gate it was first run against (bar 1 measured that gate) was removed on its results; those numbers are kept in R2.8.
 */

import "../src/testDataDir.js" // a throwaway data folder: nothing here reads or writes real saves
import { Campaign, type Quest, wanderersFor } from "../src/campaign.js"
import { findSeed, listCampaignSeeds, rollCampaignSeed } from "../src/campaignSeed.js"
import { Character, xpThresholdForLevel } from "../src/character.js"
import { weightedPick, type Rng } from "../src/dice.js"
import { afterFight, newClock } from "../src/encounterClock.js"
import { rollArcMcGuffin } from "../src/mcguffin.js"
import { awardXP, questXP, xpAwardsTable, type XPAwardDifficulty } from "../src/party.js"
import { rollEncounter } from "../src/randomTables.js"
import { ALL_BRAKES, SPACING_EARLY, SPACING_LATE, runEncounterCheck, type ThreatBrakes } from "../src/threats.js"

const RUNS = Number(process.argv[2] ?? 400)
// XP_AWARDS='{"completion":{...},"stagePushedBack":"easy"}' tries other lore/xp-awards.json values without editing the file.
if (process.env.XP_AWARDS) Object.assign(xpAwardsTable(), JSON.parse(process.env.XP_AWARDS))
const MAX_SESSIONS = 120
const END_LEVEL = 11
// One session (R2.6.1): 6 encounter checks, planned-fight slots that top it up to a fight per two checks, 4 social scenes, 2 exploration challenges, a puzzle half the time.
const SESSION = ["social", "check", "check", "fight", "exploration", "social", "check", "check", "fight", "puzzle", "social", "check", "check", "fight", "exploration", "social"] as const
const PLANNED_MIX: Record<XPAwardDifficulty, number> = { easy: 2, medium: 4, hard: 3, deadly: 1 }
// OBSTACLE_MIX='{"easy":...}' weighs non-combat obstacles' difficulty differently (the model uses the planned-fight mix).
const OBSTACLE_MIX: Record<XPAwardDifficulty, number> = process.env.OBSTACLE_MIX ? JSON.parse(process.env.OBSTACLE_MIX) : PLANNED_MIX

interface Setup { name: string; brakes: ThreatBrakes; awards: boolean }
const SETUPS: Setup[] = [
  { name: "baseline: no brakes, fights only (before steps 3-4)", brakes: { spacing: false, sessionCap: false }, awards: false },
  { name: "control: no brakes", brakes: { spacing: false, sessionCap: false }, awards: true },
  { name: "spacing + session cap (the rules)", brakes: ALL_BRAKES, awards: true },
]

/** The same small seeded source as threats.test.ts. */
function seededRng(seed: number): Rng {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

interface RunStats {
  sessions: number
  /** Fractional session at which the PC reached each level. */
  reached: Record<number, number>
  /** Encounter checks between a quest's consecutive moves (or its start and first move). */
  checksPerMove: number[]
  moves: number
  /** Longest run of whole sessions an active, not-yet-climaxed quest went with no move and no gathering thread. */
  longestGap: number
  belowRange: boolean
  /** Party top level minus the quest's levelRange minimum, at each move onto a last stage. */
  lastStageMargins: number[]
  error?: string
}

function simulate(seed: number, setup: Setup): RunStats {
  const rng = seededRng(seed)
  const seeds = listCampaignSeeds()
  const seedId = seeds[Math.floor(rng() * seeds.length)].id
  const startLevel = findSeed(seedId).levelRange[0]
  const campaign = new Campaign({ name: `Sim ${seed}`, ...rollCampaignSeed(seedId, undefined, rng).options })
  campaign.encounterClock = newClock("steady")
  rollArcMcGuffin(campaign, campaign.quests[0].name, startLevel, {}, rng)

  const party = ["Hero", "Companion"].map(name => new Character({
    name, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10, level: startLevel, xp: xpThresholdForLevel(startLevel),
  }))
  const names = party.map(c => c.name)
  const byName = new Map(party.map(c => [c.name, c]))
  const levels = () => party.map(c => c.level ?? 1)
  const top = () => Math.max(...levels())

  const stats: RunStats = { sessions: 0, reached: { [startLevel]: 0 }, checksPerMove: [], moves: 0, longestGap: 0, belowRange: false, lastStageMargins: [] }
  const lastMoveCheck = new Map<string, number>(campaign.quests.map(q => [q.name, 0]))
  const gap = new Map<string, number>()
  const checks = () => campaign.encounterClock?.checks ?? 0
  const active = () => campaign.quests.filter(q => q.status === "active" && q.escalationStages?.length)

  let session = 0
  let time = 0
  const levelUp = () => {
    const before = top()
    for (const c of party) while (c.canLevelUp()) c.levelUp(8, { roll: false })
    const after = top()
    for (let l = before + 1; l <= after; l++) stats.reached[l] = time
  }
  const pay = (difficulty: XPAwardDifficulty, reason: string) => {
    awardXP(campaign, { names, difficulty, reason }, n => byName.get(n)!, () => {})
    levelUp()
  }
  const payFight = (totalXP: number) => {
    for (const c of party) c.xp += Math.floor(totalXP / party.length)
    levelUp()
  }

  try {
    for (; session < MAX_SESSIONS && (party[0].level ?? 1) < END_LEVEL; session++) {
      const stirred = new Set<string>()
      let checksRun = 0
      let fights = 0
      for (const [i, scene] of SESSION.entries()) {
        time = session + i / SESSION.length
        if (scene === "check") {
          checksRun++
          const check = runEncounterCheck(campaign, levels(), { brakes: setup.brakes }, rng)
          if (check.outcome === "fight") {
            fights++
            payFight(check.encounter!.totalMonsterXP)
          }
          const t = check.thread
          if (!t) continue
          if (t.kind === "new_threat") {
            for (const q of active()) if (!lastMoveCheck.has(q.name)) lastMoveCheck.set(q.name, checks())
            stirred.add(t.quest)
          } else {
            stirred.add(t.quest)
            if (t.kind === "gathering") continue
            const quest = campaign.quests.find(q => q.name === t.quest)!
            stats.moves++
            stats.checksPerMove.push(checks() - (lastMoveCheck.get(quest.name) ?? 0))
            lastMoveCheck.set(quest.name, checks())
            if (t.kind === "escalation" && t.stage === t.stages && quest.levelRange) {
              stats.lastStageMargins.push(top() - quest.levelRange[0])
              if (top() < quest.levelRange[0]) stats.belowRange = true
            }
          }
        } else if (scene === "fight") {
          // A planned fight, as start_encounter runs it: only while the session is short of one fight per two checks.
          if (fights >= checksRun / 2) continue
          fights++
          const group = rollEncounter(levels(), { wanderers: wanderersFor(campaign), capDeadly: true }, rng) // as roll_encounter rolls it
          campaign.encounterClock = afterFight(campaign.encounterClock ?? newClock("steady"), group.type)
          payFight(group.totalMonsterXP)
        } else if (setup.awards) {
          const obstacle = scene === "exploration" || rng() < 0.5
          if (obstacle) pay(weightedPick(Object.keys(PLANNED_MIX) as XPAwardDifficulty[], d => OBSTACLE_MIX[d], rng), scene)
        }
      }

      // Session end: a threat that came to a head is settled (the party wins), paid from lore/xp-awards.json.
      for (const q of active()) {
        if (!q.climaxed) continue
        while (q.progress && q.progress.marked < q.progress.needed) campaign.markMilestone(q.name)
        const before: Pick<Quest, "status" | "escalationStage"> = { status: q.status, escalationStage: q.escalationStage }
        campaign.updateQuest(q.name, { status: "completed" })
        if (setup.awards) for (const due of questXP(campaign, q, before)) pay(due.difficulty, due.reason)
      }
      for (const q of active()) {
        if (q.climaxed) continue
        const run = stirred.has(q.name) ? 0 : (gap.get(q.name) ?? 0) + 1
        gap.set(q.name, run)
        stats.longestGap = Math.max(stats.longestGap, run)
      }
      campaign.closeSession("Simulated session.")
    }
  } catch (err) {
    stats.error = (err as Error).message
  }
  stats.sessions = session
  return stats
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN)
const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN
}
const pct = (x: number) => `${(100 * x).toFixed(1)}%`
const f1 = (x: number) => (Number.isNaN(x) ? "-" : x.toFixed(1))

console.log(`Pacing simulation: ${RUNS} runs per setup, ${SESSION.filter(s => s === "check").length} checks per session, spacing ${SPACING_EARLY}/${SPACING_LATE}, quest awards ${JSON.stringify(xpAwardsTable().completion)}.`)
for (const setup of SETUPS) {
  const runs = Array.from({ length: RUNS }, (_, i) => simulate(i + 1, setup))
  const errors = runs.filter(r => r.error)
  const perLevel = Array.from({ length: 10 }, (_, i) => {
    const l = i + 1
    const spans = runs.filter(r => r.reached[l] !== undefined && r.reached[l + 1] !== undefined).map(r => r.reached[l + 1] - r.reached[l])
    return `L${l} ${f1(mean(spans))} (n=${spans.length})`
  })
  const cpm = runs.flatMap(r => r.checksPerMove)
  const gaps = runs.map(r => r.longestGap)
  const maxGap = Math.max(...gaps)
  const below = runs.filter(r => r.belowRange).length / runs.length
  console.log(`\n## ${setup.name}`)
  console.log(`sessions per level: ${perLevel.join(", ")}`)
  console.log(`checks per stage: mean ${f1(mean(cpm))}, median ${quantile(cpm, 0.5)}, p90 ${quantile(cpm, 0.9)}`)
  console.log(`stages per session: ${mean(runs.map(r => r.moves / Math.max(1, r.sessions))).toFixed(2)}`)
  console.log(`longest gap without a move (sessions): mean ${f1(mean(gaps))}, p95 ${quantile(gaps, 0.95)}, max ${maxGap}; runs over 3: ${pct(gaps.filter(g => g > 3).length / runs.length)}`)
  const margins = runs.flatMap(r => r.lastStageMargins)
  console.log(`last stage reached below level range: ${pct(below)} of runs; party level minus range minimum there: min ${Math.min(...margins)}, p5 ${quantile(margins, 0.05)}, median ${quantile(margins, 0.5)} (n=${margins.length})`)
  console.log(`bar 2 (no threat silent more than 3 sessions): max ${maxGap} -> ${maxGap <= 3 ? "pass" : "FAIL"}`)
  console.log(`bar 3 (last stage below range in < 5% of runs): ${pct(below)} -> ${below < 0.05 ? "pass" : "FAIL"}`)
  if (errors.length) console.log(`runs cut short by an error: ${errors.length} (${[...new Set(errors.map(r => r.error))].join("; ")})`)
}
