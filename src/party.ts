/**
 * Party-roster logic behind the tools that work on a campaign's partyMembers (get_campaign's
 * partyRoster, party_short_rest/party_long_rest, start_encounter's includeParty,
 * suggest_encounter_difficulty). Lives here, not in index.ts, so tests exercise the real code.
 * No MCP/transport imports.
 */

import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"
import { XP_AWARD_PREFIX, isDefeatedNPC, isFriendly, type Campaign, type NPC, type Quest } from "./campaign.js"
import type { AdvanceWorldClockResult, WorldClockView } from "./calendar.js"
import { save as saveCampaign } from "./campaignStore.js"
import { Character, xpThresholdForLevel, type Resource } from "./character.js"
import { buildCharacterFromSRD, rollBuildOptions, rollLevelUps, rollWeaponMasteries, setWeaponMasteries } from "./characterBuilder.js"
import { deleteCharacter, exists, loadOrThrow, save, slugify } from "./characterStore.js"
import type { Rng } from "./dice.js"
import { fuzzyMatch } from "./fuzzyMatch.js"
import { villainCircles } from "./mcguffin.js"
import { listClasses2024, listSpecies2024 } from "./srd2024.js"
import { PRESSURE_SITUATIONS, rollNPC } from "./randomTables.js"
import { addSheetSpell, rollSpells, syncSpellSlots } from "./spellcasting.js"
import { XP_THRESHOLDS_BY_LEVEL, type Encounter } from "./encounter.js"
import { clearSustainedSpellEffect, expireTemporaryEffects } from "./encounterService.js"

/**
 * Resolves partyMembers to their saved characters by slug identity, deduping entries that resolve
 * to the same file (e.g. "Grog"/"GROG"), so nothing is applied twice to one character. Skips
 * (rather than throws for) a missing character or one whose file fails to load, so one bad file
 * doesn't abort the whole roster.
 */
export function resolvePartyCharacters(
  partyMembers: string[],
): { resolved: { name: string; character: Character }[]; skipped: string[] } {
  const seenSlugs = new Set<string>()
  const resolved: { name: string; character: Character }[] = []
  const skipped: string[] = []
  for (const name of partyMembers) {
    const slug = slugify(name)
    if (seenSlugs.has(slug)) continue
    if (!exists(name)) {
      skipped.push(name)
      continue
    }
    let character: Character
    try {
      character = loadOrThrow(name)
    } catch (err) {
      skipped.push(`${name} (${err instanceof Error ? err.message : String(err)})`)
      continue
    }
    seenSlugs.add(slug)
    resolved.push({ name, character })
  }
  return { resolved, skipped }
}

/** A rest takes an hour or more, so never while a fight is running. */
export function assertCanRest(encounter: Encounter | null): void {
  if (encounter) {
    throw new Error("Can't rest during an encounter: end_encounter first (or discard_encounter if it was started by mistake).")
  }
}

function advanceRestClock(campaign: Campaign, hours: number): {
  time?: WorldClockView
  crossedFestivals?: string[]
  seasonChanged?: AdvanceWorldClockResult["seasonChanged"]
  yearChanged?: AdvanceWorldClockResult["yearChanged"]
} {
  if (!campaign.worldClock) return {}
  const adv = campaign.advanceWorldClock({ hours })
  return {
    time: adv.view,
    ...(adv.crossedFestivals.length ? { crossedFestivals: adv.crossedFestivals } : {}),
    ...(adv.seasonChanged ? { seasonChanged: adv.seasonChanged } : {}),
    ...(adv.yearChanged ? { yearChanged: adv.yearChanged } : {}),
  }
}

export function partyShortRest(campaign: Campaign, encounter: Encounter | null = null) {
  assertCanRest(encounter)
  const { resolved, skipped } = resolvePartyCharacters(campaign.partyMembers)
  const rested: { name: string; resources: Resource[] }[] = []
  for (const { name, character } of resolved) {
    const prevConc = character.concentration
    character.shortRest()
    save(character)
    if (prevConc) clearSustainedSpellEffect(character.name, prevConc, { partyMembers: campaign.partyMembers })
    rested.push({ name, resources: character.resources })
  }
  if (rested.length > 0) {
    expireTemporaryEffects({ maxDurationMinutes: 60, partyMembers: campaign.partyMembers })
  }
  const clockUpdate = rested.length > 0 ? advanceRestClock(campaign, 1) : {}
  return { rested, skipped, ...clockUpdate }
}

/** party_long_rest. A dead or 0-hp party member is skipped (a long rest needs at least 1 hp) and listed in `skipped`. */
export function partyLongRest(campaign: Campaign, encounter: Encounter | null = null) {
  assertCanRest(encounter)
  const { resolved, skipped } = resolvePartyCharacters(campaign.partyMembers)
  const results: { name: string; hp: number; hitDiceRemaining: number; exhaustionLevel: number }[] = []
  for (const { name, character } of resolved) {
    if (character.isDead()) {
      skipped.push(`${name} (dead)`)
      continue
    }
    if (character.hp === 0) {
      skipped.push(`${name} (at 0 HP: heal 1 first)`)
      continue
    }
    const prevConc = character.concentration
    character.longRest()
    save(character)
    if (prevConc) clearSustainedSpellEffect(character.name, prevConc, { partyMembers: campaign.partyMembers })
    results.push({
      name,
      hp: character.hp,
      hitDiceRemaining: character.hitDiceRemaining,
      exhaustionLevel: character.exhaustionLevel(),
    })
  }
  if (results.length > 0) {
    expireTemporaryEffects({ maxDurationMinutes: 480, partyMembers: campaign.partyMembers })
  }
  const clockUpdate = results.length > 0 ? advanceRestClock(campaign, 8) : {}
  return { results, skipped, ...clockUpdate }
}

/** start_encounter's includeParty: appends every living party member not already listed (compared by slug). */
export function expandCombatantsWithParty<T extends { name: string; team?: string }>(
  combatants: T[],
  includeParty: boolean,
  campaign: Campaign | null,
): (T | { name: string; modifier: number; xp: number; team?: string })[] {
  if (!includeParty || !campaign) return combatants
  // A symbol-only ad-hoc name ("???") has no slug and can't match a party member, so keep it raw.
  const slugOf = (name: string) => { try { return slugify(name) } catch { return name } }
  const explicitSlugs = new Set(combatants.map(c => slugOf(c.name)))
  const partySlugs = new Set(campaign.partyMembers.map(slugify))
  // Added members join a listed party member's side, or "party" vs "no team" counts as two sides and combat never ends.
  const team = combatants.find(c => partySlugs.has(slugOf(c.name)))?.team
  const partyAdditions = resolvePartyCharacters(campaign.partyMembers)
    .resolved.filter(({ name, character }) => !character.isDead() && !explicitSlugs.has(slugify(name)))
    .map(({ name }) => ({ name, modifier: 0, xp: 0, ...(team ? { team } : {}) }))
  return [...combatants, ...partyAdditions]
}

/** suggest_encounter_difficulty's partyLevels fallback. Throws if no party member has a level. */
export function resolvePartyLevels(campaign: Campaign): number[] {
  const levels = resolvePartyCharacters(campaign.partyMembers)
    .resolved.map(({ character }) => character.level)
    .filter((level): level is number => level !== undefined)
  if (levels.length === 0) {
    throw new Error("No partyMembers resolved to a saved character with a level set -- pass partyLevels explicitly.")
  }
  return levels
}

/** The campaign party's saved characters (none without a campaign): generate_loot/generate_hoard lean magic items toward them. */
export function campaignParty(campaign: Campaign | null): Character[] {
  return campaign ? resolvePartyCharacters(campaign.partyMembers).resolved.map(({ character }) => character) : []
}

/** An omitted generate_loot/generate_hoard partyLevel: the party's rounded average level. */
export function averagePartyLevel(party: Character[]): number {
  if (party.length === 0) throw new Error("No partyLevel given and no campaign party with a saved character to take it from -- pass partyLevel.")
  return Math.round(party.reduce((sum, c) => sum + (c.level ?? 1), 0) / party.length)
}

export type XPAwardDifficulty = "easy" | "medium" | "hard" | "deadly"

export interface XPAward {
  name: string
  xpGained: number
  xp: number
  level: number
  readyToLevel: boolean
}

/**
 * award_xp: XP for a win that wasn't a fight (a bypassed guard post, a hard bargain, a milestone).
 * Each named character -- or every party member when `names` is omitted -- gains `amount`, or, by
 * `difficulty`, their own level's XP threshold for an encounter of that difficulty, so outwitting
 * a fight pays what winning it would. Loads everyone before saving anyone (as awardEncounterXP),
 * and appends a log entry to `campaign` (the caller saves it).
 */
export function awardXP(
  campaign: Campaign | null,
  input: { names?: string[]; amount?: number; difficulty?: XPAwardDifficulty; reason: string },
  load: (name: string) => Character = loadOrThrow,
  persist: (character: Character) => void = save,
): { awards: XPAward[]; logEntry?: string } {
  const { names, amount, difficulty, reason } = input
  if ((amount === undefined) === (difficulty === undefined)) {
    throw new Error("Pass exactly one of amount or difficulty.")
  }
  if (amount !== undefined && (!Number.isInteger(amount) || amount < 1)) {
    throw new Error(`amount must be a positive whole number, got ${amount}.`)
  }
  let characters: Character[]
  if (names && names.length > 0) {
    // One award per character even if a name is repeated in another spelling ("Thassa"/"thassa").
    const bySlug = new Map(names.map(n => [slugify(n), n]))
    characters = [...bySlug.values()].map(load)
  } else {
    if (!campaign) throw new Error("No active campaign to take the party from -- pass names.")
    // The dead earn nothing, as in end_encounter's split.
    characters = resolvePartyCharacters(campaign.partyMembers).resolved.map(r => r.character).filter(c => !c.isDead())
    if (characters.length === 0) throw new Error("The campaign's party is empty or all dead -- pass names.")
  }

  if (amount !== undefined) {
    for (const character of characters) {
      const level = character.level ?? 1
      // A milestone may always carry them to the next level, even when that's more than two deadly fights.
      const toNextLevel = level < 20 ? xpThresholdForLevel(level + 1) - character.xp : 0
      const cap = Math.max(2 * XP_THRESHOLDS_BY_LEVEL[level].deadly, toNextLevel)
      if (amount > cap) {
        throw new Error(
          `${amount} XP is more than ${character.name} can earn in one award at level ${level} (at most ${cap}: twice a deadly fight's worth, or enough to reach the next level). Award it in parts with a reason for each, or use difficulty.`,
        )
      }
    }
  }
  const awards = characters.map(character => {
    const level = character.level ?? 1
    const xpGained = amount ?? XP_THRESHOLDS_BY_LEVEL[level][difficulty!]
    character.xp += xpGained
    return { name: character.name, xpGained, xp: character.xp, level, readyToLevel: character.canLevelUp() }
  })
  characters.forEach(persist)

  const logEntry = campaign
    ? `${XP_AWARD_PREFIX}${difficulty ?? "fixed"}): ${awards.map(a => `${a.name} +${a.xpGained}`).join(", ")} -- ${reason}`
    : undefined
  if (campaign && logEntry) campaign.addLogEntry(logEntry)
  return { awards, ...(logEntry ? { logEntry } : {}) }
}

type QuestKind = NonNullable<Quest["kind"]> | "plain"

let xpAwards: { completion: Record<QuestKind, XPAwardDifficulty>; stagePushedBack: XPAwardDifficulty } | undefined
/** lore/xp-awards.json: the difficulty a completed quest pays by kind, and a stage pushed back. */
export function xpAwardsTable() {
  xpAwards ??= readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/xp-awards.json"))
  return xpAwards!
}

/**
 * The XP a recorded quest change earns, by lore/xp-awards.json: completing it (from active) pays once by its kind, and pushing
 * its threat back pays per stage below the lowest stage already paid, so raising and lowering it again pays nothing.
 * A stage that advances, or a failed quest, pays nothing. Marks the quest so it never pays twice.
 */
export function questXP(
  campaign: Campaign,
  quest: Quest,
  before: Pick<Quest, "status" | "escalationStage">,
): { difficulty: XPAwardDifficulty; reason: string }[] {
  if (before.status !== "active") return []
  const table = xpAwardsTable()
  const pay: { difficulty: XPAwardDifficulty; reason: string }[] = []
  if (quest.status === "completed" && !quest.xpPaid) {
    pay.push({ difficulty: table.completion[quest.kind ?? "plain"], reason: `completed "${quest.name}"` })
    campaign.updateQuest(quest.name, { xpPaid: true })
  }
  const stage = quest.escalationStage
  const floor = Math.min(before.escalationStage ?? 0, quest.lowestStagePaid ?? Infinity)
  if (stage !== undefined && stage < floor) {
    for (let s = floor - 1; s >= stage; s--) pay.push({ difficulty: table.stagePushedBack, reason: `pushed "${quest.name}" back to stage ${s}` })
    campaign.updateQuest(quest.name, { lowestStagePaid: stage })
  }
  return pay
}

/** upsert_quest's pay: questXP's awards paid to the living campaign party through awardXP (each logged), or why nobody was paid. */
export function payQuestXP(
  campaign: Campaign,
  quest: Quest,
  before: Pick<Quest, "status" | "escalationStage">,
  load: (name: string) => Character = loadOrThrow,
  persist: (character: Character) => void = save,
): { paid: { reason: string; difficulty: XPAwardDifficulty; awards: XPAward[] }[]; skipped?: string } {
  const due = questXP(campaign, quest, before)
  if (due.length === 0) return { paid: [] }
  if (!resolvePartyCharacters(campaign.partyMembers).resolved.some(({ character }) => !character.isDead())) {
    return { paid: [], skipped: "The campaign's party is empty or all dead: no XP paid." }
  }
  return { paid: due.map(({ difficulty, reason }) => ({ reason, difficulty, awards: awardXP(campaign, { difficulty, reason }, load, persist).awards })) }
}

/**
 * generate_companion: rolls a companion (rollNPC for name and persona, rollBuildOptions steered
 * away from the party's classes and species), levels it to `level` (default: the party's highest,
 * else 1; rollLevelUps rolls the subclass and ASIs), rolls its spells and weapon masteries at that
 * level, saves it and, with a campaign, adds it to the party. A failed party save deletes the new sheet again, so a retry
 * never leaves a stray companion behind.
 *
 * `fromNpc` turns an existing campaign NPC (e.g. a seed's companion) into the companion instead:
 * its name, its motive as the motivation and its description as the look (voice and the rest still
 * rolled), the species its description names, a martial class when its stat block is a fighter's, and the NPC entry is removed once
 * it's in the party, so it isn't both.
 */
export function generateCompanion(
  campaign: Campaign | null,
  level?: number,
  rng: Rng = Math.random,
  { fromNpc }: { fromNpc?: string } = {},
): { character: Character; formerOccupation?: string } {
  const source = fromNpc ? companionSourceNpc(campaign, fromNpc) : undefined
  const taken = campaign?.namesInPlay() ?? []
  let npc = rollNPC(rng, {}, taken)
  if (source) npc = { ...npc, name: source.name }
  else for (let tries = 0; exists(npc.name) && tries < 20; tries++) npc = rollNPC(rng, {}, taken)
  if (exists(npc.name)) throw new Error(source ? `"${source.name}" is already saved as a character.` : "Could not roll an unused companion name; try again.")

  const party = campaign ? resolvePartyCharacters(campaign.partyMembers).resolved.map(m => m.character) : []
  const partyClasses = party.flatMap(c => c.characterClass ?? [])
  const statClass = source?.statBlock ? STAT_BLOCK_CLASSES[source.statBlock] : undefined
  const options = rollBuildOptions(npc.name, {
    // Avoiding every other class leaves the stat block's own.
    classes: statClass ? listClasses2024().filter(c => c !== statClass) : partyClasses,
    species: party.flatMap(c => c.race ?? []),
  }, rng)
  const named = source && speciesNamedIn(source.description)
  if (named) options.species = named
  const character = new Character({ ...buildCharacterFromSRD(options), isPlayerCharacter: false })
  const temperament = npc.temperament[0].toUpperCase() + npc.temperament.slice(1)
  character.setPersona({
    voice: npc.manner,
    quirks: `${npc.quirk}. ${temperament}; ${npc.virtue}, but ${npc.flaw}. Looks: ${source?.description.replace(/\.$/, "") ?? npc.look}. ` +
      `Under pressure -- ${PRESSURE_SITUATIONS.map(s => `${s}: ${npc.reactions[s]}`).join("; ")}.`,
    motivation: source?.motive ?? `${npc.wants} (${npc.drive})`,
  })
  const partyLevel = Math.max(1, ...party.map(c => c.level ?? 1))
  rollLevelUps(character, level ?? partyLevel, rng)
  syncSpellSlots(character)
  for (const spell of rollSpells(character, rng)) addSheetSpell(character, { spell, source: "class" })
  const masteries = rollWeaponMasteries(character, rng)
  if (masteries.length) setWeaponMasteries(character, masteries)
  save(character)

  if (campaign) {
    try {
      campaign.addPartyMember(character.name)
      if (source) campaign.removeNPC(source.name)
      saveCampaign(campaign)
    } catch (err) {
      deleteCharacter(character.name)
      // The save failed, so the NPC stays: put it back on the caller's copy too.
      if (source && !campaign.npcs.includes(source)) campaign.npcs.push(source)
      throw err
    }
  }
  // An NPC with a description already has a past: a rolled occupation would contradict it.
  return { character, ...(source?.description ? {} : { formerOccupation: npc.occupation }) }
}

/** The class an NPC's SRD stat block reads as; any other stat block (a commoner, a monster) leaves the class rolled. */
const STAT_BLOCK_CLASSES: Record<string, string> = {
  priest: "Cleric", acolyte: "Cleric", "cult-fanatic": "Warlock",
  mage: "Wizard", archmage: "Wizard", druid: "Druid",
  scout: "Ranger", spy: "Rogue", assassin: "Rogue", bandit: "Rogue",
  guard: "Fighter", veteran: "Fighter", thug: "Fighter", knight: "Fighter", gladiator: "Fighter", "bandit-captain": "Fighter",
  berserker: "Barbarian",
}

/** Adjective and plural forms NPC prose uses for a species ("a dwarven smith", "raised by elves"). */
const SPECIES_FORMS: Record<string, string[]> = {
  Dwarf: ["dwarven", "dwarvish", "dwarves"],
  Elf: ["elven", "elvish", "elves"],
  Gnome: ["gnomish"],
  Orc: ["orcish"],
  Halfling: ["halfling"],
}

/** A 2024 or homebrew species the text names as a whole word, by name, plural or adjective, longest form first ("Half-Elf" before "Elf"). */
export function speciesNamedIn(text: string): string | undefined {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const forms = listSpecies2024().flatMap(s => [s, `${s}s`, ...(SPECIES_FORMS[s] ?? [])].map(form => ({ form, species: s })))
  return forms
    .sort((a, b) => b.form.length - a.form.length)
    .find(({ form }) => new RegExp(`\\b${escape(form)}\\b`, "i").test(text))?.species
}

/** The campaign NPC generate_companion's fromNpc names, by exact or fuzzy name; refuses a defeated, unfriendly or plotting one. */
function companionSourceNpc(campaign: Campaign | null, name: string): NPC {
  if (!campaign) throw new Error("fromNpc needs an active campaign, since the NPC comes from it.")
  const npc = campaign.npcs.find(n => n.name === name) ?? campaign.npcs.find(n => n.name === fuzzyMatch(name, campaign.npcs.map(c => c.name)))
  if (!npc) throw new Error(`No NPC named "${name}" in campaign "${campaign.name}". Known NPCs: ${campaign.npcs.map(n => n.name).join(", ") || "none"}.`)
  if (isDefeatedNPC(npc)) throw new Error(`${npc.name} is dead or defeated and can't join the party.`)
  const villain = villainCircles(campaign.quests).find(c => c.names.includes(npc.name))?.names[0]
  // A plotter only passes once turned, i.e. its disposition now leads with a friendly word.
  if (!isFriendly(npc.disposition)) {
    throw new Error(
      `${npc.name} ${villain ? `is part of ${villain}'s plot` : `isn't friendly (disposition: "${npc.disposition}")`}; ` +
        "turn them first in play (upsert_npc disposition), then try again.",
    )
  }
  return npc
}
