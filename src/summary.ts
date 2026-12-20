/**
 * One-line, human-readable summaries of tool results ("d20 14 +5 = 19 vs AC 15 → hit, 7 damage"),
 * returned as the first content block ahead of the full JSON so the DM can show the player the real
 * numbers verbatim. Pure formatting over dice.ts/character.ts/encounter.ts result shapes; no
 * MCP/transport imports.
 */

import type { AttackResult, Condition } from "./character.js"
import type { CheckResult, D20RollResult, DamageRollResult, RollResult } from "./dice.js"
import type { EncounterCheck } from "./encounterClock.js"
import type { ThreadResult } from "./threats.js"
import type { OracleAnswerResult } from "./oracle.js"

const signed = (n: number) => (n < 0 ? `- ${-n}` : `+ ${n}`)
const withModifier = (base: string, modifier: number) => (modifier === 0 ? base : `${base} ${signed(modifier)}`)

/** "d20 14 + 5 = 19", "d20 [14, 6] adv → 14 + 5 = 19", with a nat 20/nat 1 note. */
export function d20Text(roll: D20RollResult): string {
  const die =
    roll.mode === "normal"
      ? `d20 ${roll.chosen}`
      : `d20 [${roll.rolls.join(", ")}] ${roll.mode === "advantage" ? "adv" : "dis"} → ${roll.chosen}`
  // Only the die face: a crit on 19 (Champion) isn't a nat 20; attackLine reports the crit itself.
  const note = roll.chosen === 20 ? " (nat 20)" : roll.isCriticalMiss ? " (nat 1)" : ""
  return `${withModifier(die, roll.modifier)} = ${roll.total}${note}`
}

/** "3d6+2: [3, 4, 5] + 2 = 14". */
export function rollText(result: RollResult): string {
  return `${result.notation}: ${withModifier(`[${result.rolls.join(", ")}]`, result.modifier)} = ${result.total}`
}

const SCALING_TEXT = { resisted: "halved", vulnerable: "doubled", "resisted and vulnerable": "halved then doubled", immune: "immune" }

/** "7 (1d8+3: [4] + 3)", "16 crit (1d8+3: [4, 6] + 3 + 3)", "3 (1d8+3: [4] + 3 = 7, halved)". */
export function damageText(damage: DamageRollResult): string {
  const base = Math.max(0, damage.rolls.reduce((sum, r) => sum + r, 0) + damage.modifier + damage.flatBonus)
  const scaled = damage.scaling ? `${base}, ${SCALING_TEXT[damage.scaling]}` : ""
  const head = `${damage.total}${damage.critical ? " crit" : ""}`
  if (damage.rolls.length === 0) return `${head} (fixed${scaled && ` ${scaled}`})`
  const parts = withModifier(withModifier(`[${damage.rolls.join(", ")}]`, damage.modifier), damage.flatBonus)
  return `${head} (${damage.notation}: ${parts}${scaled && ` = ${scaled}`})`
}

export function checkLine(label: string, result: CheckResult): string {
  return `${label}: ${d20Text(result.roll)} vs DC ${result.dc} → ${result.success ? "success" : "failure"}`
}

export function attackLine(attacker: string, result: AttackResult, targetName?: string): string {
  const head = `${attacker} attacks${targetName ? ` ${targetName}` : ""}: ${d20Text(result.roll)} vs AC ${result.targetAC}`
  if (!result.hit) return `${head} → miss`
  return `${head} → ${result.roll.isCriticalHit || result.damage?.critical ? "critical hit" : "hit"}${result.damage ? `, ${damageText(result.damage)} damage` : ""}`
}

/** "Goblin: 3/7 HP, bloodied" -- bloodied at half or below, "down" at 0. */
export function hpText(name: string, hp: number, maxHp: number): string {
  const state = hp <= 0 ? ", down" : hp * 2 <= maxHp ? ", bloodied" : ""
  return `${name}: ${hp}/${maxHp} HP${state}`
}

export function conditionsText(name: string, conditions: Condition[] | undefined): string {
  const list = (conditions ?? []).map(
    c => `${c.name}${c.level ? ` ${c.level}` : ""}${c.roundsRemaining !== undefined ? ` (${c.roundsRemaining} rds)` : ""}`,
  )
  return `${name} conditions: ${list.length > 0 ? list.join(", ") : "none"}`
}

export function deathSaveLine(
  name: string,
  roll: D20RollResult,
  state: { hp: number; successes: number; failures: number; isDead: boolean },
): string {
  const outcome = state.isDead
    ? "dies"
    : state.hp > 0
      ? `is back up at ${state.hp} HP`
      : state.successes >= 3
        ? "is stable"
        : `successes ${state.successes}/3, failures ${state.failures}/3`
  return `${name} death save: ${d20Text(roll)} vs DC 10 → ${outcome}`
}

/** "Round 2 -- Goblin's turn (7/7 HP). Next: Thorn, Pike." -- or the fight-over notice. */
export function turnLine(state: {
  round: number
  current: { name: string; hp: number; maxHp: number }
  upcoming: { name: string }[]
  combatOver: boolean
  partyDefeated?: boolean
}): string {
  if (state.combatOver && state.partyDefeated) return `Round ${state.round}: combat is over -- the party fell. Call end_encounter, then ask the oracle what the foes do.`
  if (state.combatOver) return `Round ${state.round}: combat is over. Call end_encounter to award XP.`
  const next = state.upcoming.length > 0 ? ` Next: ${state.upcoming.map(u => u.name).join(", ")}.` : ""
  return `Round ${state.round}: ${state.current.name}'s turn (${state.current.hp}/${state.current.maxHp} HP).${next}`
}

type LootedItem = { name: string; rarity?: string; spell?: string }
const lootedItemText = (i: LootedItem) => (i.rarity ? `${i.name} (${i.rarity.toLowerCase()} magic item${i.spell ? `, ${i.spell}` : ""})` : i.name)

/** "Goblin carried: Scimitar, Leather Armor, 4 sp → Thorn" -- coins under 1 gp shown as sp. */
export function lootLine(loot: { creature: string; items: LootedItem[]; gp: number }, lootedBy?: string): string {
  const coins = loot.gp <= 0 ? [] : [loot.gp < 1 ? `${Math.round(loot.gp * 10)} sp` : `${loot.gp} gp`]
  const things = [...loot.items.map(lootedItemText), ...coins]
  return `${loot.creature} carried: ${things.length > 0 ? things.join(", ") : "nothing of value"}${lootedBy && things.length > 0 ? ` → ${lootedBy}` : ""}`
}

/** loot_creature target "all": "Goblin 1 carried: Scimitar, 3 gp; Goblin 2 carried: nothing of value → Thorn". */
export function lootAllLine(bodies: { creature: string; items: LootedItem[]; gp: number }[], lootedBy?: string): string {
  const gotAnything = bodies.some(b => b.items.length > 0 || b.gp > 0)
  return bodies.map(b => lootLine(b)).join("; ") + (lootedBy && gotAnything ? ` → ${lootedBy}` : "")
}

/** "Stash (rolled): 85 gp; A jade hairpin carved as a coiled river eel (25 gp); Cloak of Billowing (common magic item) → Thorn". */
export function hoardLine(hoard: { size: string; sizeRolled: boolean; gp: number; valuables: { name: string }[]; items: LootedItem[] }, takenBy?: string): string {
  const things = [...(hoard.gp > 0 ? [`${hoard.gp} gp`] : []), ...hoard.valuables.map(v => v.name), ...hoard.items.map(lootedItemText)]
  const size = `${hoard.size[0].toUpperCase()}${hoard.size.slice(1)}${hoard.sizeRolled ? " (rolled)" : ""}`
  return `${size}: ${things.length > 0 ? things.join("; ") : "nothing of value"}${takenBy && things.length > 0 ? ` → ${takenBy}` : ""}`
}

/** 'Oracle (even): "Is the bridge guarded?" d100 44 → yes, but. Event (chaos 5): npc acts | spark: Betray / Supplies'. */
export function oracleLine(question: string, result: OracleAnswerResult): string {
  const parts = [`Oracle (${result.likelihoodRolled ? "rolled: " : ""}${result.likelihood.replace("_", " ")}): "${question}" d100 ${result.roll} → ${result.answer}.`]
  if (result.price) parts.push(`Price: ${result.price.map(p => p.category).join("; ")}.`)
  const event = result.randomEvent
  if (event) {
    const r = event.referent
    // This line is shown to the player: a secret appears only as a clue, and an NPC (maybe one the party hasn't met) is never named.
    const what = r?.kind === "secret" ? "a clue surfaces" : `${event.focus.replace("_", " ")}${r && r.kind !== "npc" ? ` → ${r.name}` : ""}`
    parts.push(`Event (chaos ${result.chaos}): ${what} | spark: ${event.spark.verb} / ${event.spark.noun}`)
  }
  return parts.join(" ")
}

const EMPTY_CHECK: Record<string, string> = {
  quiet: "quiet",
  tracks: "tracks of something nearby",
  hazard: "a hazard",
  discovery: "a discovery",
  stranger: "a stranger crosses your path",
}

/** "Encounter check (steady, 8/20): d20 17 → encounter, hard, signs first; reaction 2d6 6 uncertain, 90 ft". Names no monster, threat or secret: the DM reveals them. */
export function encounterCheckLine(check: EncounterCheck & { thread?: ThreadResult }): string {
  const head = `Encounter check (${check.tempo}, ${check.chance}/20): ${check.chained ? "follow-up" : `d20 ${check.d20}`} →`
  const e = check.encounter
  if (e) return `${head} encounter, ${e.difficulty}${e.signsFirst ? ", signs first" : ""}; reaction 2d6 ${e.reaction.roll} ${e.reaction.attitude}, ${e.distanceFeet} ft`
  const lull = check.chance === 0 ? " (lull)" : ""
  const t = check.thread
  const what = !t ? EMPTY_CHECK[check.outcome] : t.kind === "escalation" ? `a threat grows (${t.stage}/${t.stages})` : t.kind === "climax" ? "a threat comes to a head" : t.kind === "gathering" ? "signs of a gathering threat" : "a new threat stirs"
  return `${head} no fight${lull}; d8 ${check.d8}: ${what}`
}
