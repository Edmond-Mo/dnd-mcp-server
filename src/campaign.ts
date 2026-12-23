/** A stateful record of a single, ongoing campaign's narrative state. No MCP/transport imports. */

import { DEFAULT_CHAOS } from "./dice.js"
import { CAMPAIGN_TONES, type CampaignTone } from "./campaignTone.js"
import {
  advanceWorldClock as advanceCalendarClock,
  normalizeWorldClock,
  setWorldClock as setCalendarClock,
  worldClockView,
  type AdvanceWorldClockInput,
  type AdvanceWorldClockResult,
  type SetWorldClockInput,
  type WorldClock,
} from "./calendar.js"
import { normalizeAtlas, type CampaignAtlas } from "./atlas.js"
import { type EncounterClock, type Tempo, encounterClockView, newClock, normalizeClock } from "./encounterClock.js"
import { fuzzyMatch } from "./fuzzyMatch.js"
import { slugifyName } from "./slug.js"
import { splitTopics } from "./topics.js"

export interface Quest {
  name: string
  status: "active" | "completed" | "failed"
  notes: string
  /**
   * Ordered stages describing how this quest's threat escalates if left unchecked -- for a
   * BBEG-driven quest, the same list `loadCampaignSeed` already bakes into `notes` as static text
   * (see campaignSeed.ts), carried here too so live progress through it can actually be tracked.
   * Optional -- most quests have no escalation arc.
   */
  escalationStages?: string[]
  /** Who drives this threat (a villain, or the lieutenant who inherited the plan), so what follows their fall can name them. */
  villain?: string
  /** 1-indexed position in `escalationStages` the campaign has actually reached. Meaningless without `escalationStages`; `updateQuest` rejects a value outside that array's range. */
  escalationStage?: number
  /** Something about this quest draws trouble (a MacGuffin's pull): while it's active, encounter_check fights come more often. */
  pull?: string
  /** A progress track (Ironsworn-style): the quest can end decisively (completed or failed) only once `marked` reaches `needed`. */
  progress?: { marked: number; needed: number }
  /** What kind of threat this is: whose fall (or win) decides what follows it. Older saves infer it from `progress`/`villain`. */
  kind?: "villain" | "mcguffin" | "aftermath"
  /** The party levels the threat is written for (the seed's, or from the villain's CR); nothing waits on it. */
  levelRange?: [number, number]
  /** The threat has had its climax: later story threads pass it by. */
  climaxed?: boolean
  /** When a story thread last moved it (a counter across the campaign's quests), so threats take turns. */
  lastAdvanced?: number
  /** Signs results given for the current stage (threats.ts stops foreshadowing after two); reset when the stage moves. */
  signsShown?: number
  /** A parent threat quest's name: the two share one turn in the thread rotation. */
  partOf?: string
  /** The encounter check (the clock's `checks`) at which a story thread last moved it, for threats.ts's spacing. */
  movedAtCheck?: number
  /** A story thread moved it this session (cleared by close_session): one stage per session. */
  movedThisSession?: boolean
  /** The server paid the party XP for completing it (party.ts's questXP), so it never pays twice. */
  xpPaid?: boolean
  /** The lowest escalation stage the party was paid for pushing it back to: only a new low pays again. */
  lowestStagePaid?: number
}

export interface NPC {
  name: string
  description: string
  disposition: string
  lastSeen?: string
  /** An SRD monster index (see srd.ts), carried over if this NPC came from lore.ts. */
  statBlock?: string
  /**
   * Present if this NPC is a vendor. Stock is infinite/always-available -- buying via buy_item
   * never decrements this list, matching how NPCs elsewhere in this codebase are reusable
   * templates rather than tracking a depleting resource.
   */
  shop?: { itemName: string; price: number }[]
  /** What this NPC wants, so they can push back on the party instead of agreeing to everything. */
  motive?: string
  /** Whether the party has learned this NPC's proper name in play. Omitted/true = known; false = DM-only until introduced. */
  nameKnown?: boolean
  /** Observable handle shown in briefs and player-facing UI before `nameKnown` is true (e.g. "Young woman with a birch broom"). */
  alias?: string
}

export interface Location {
  name: string
  description: string
  notes?: string
  /** What wanders here, for encounter_check/roll_encounter without a type: SRD monster types, or "monster:<exact SRD name>" for a story creature. */
  wanderers?: string[]
}

export interface LogEntry {
  /** Set by addLogEntry itself -- never caller-supplied, so log ordering stays trustworthy. */
  timestamp: string
  text: string
}

/** A truth the DM has decided but the party hasn't discovered -- revealed once they do. */
export interface Secret {
  text: string
  revealed: boolean
}

/** Session-zero answers: how dark and lethal the game runs, plus hard limits. */
export interface LinesAndVeils {
  /** Content that never appears, in the player's words (anything not on the topic list). */
  lines: string[]
  /** Content that can happen, but off-screen, in the player's words. */
  veils: string[]
  /** Lines from lore/content-topics.json: rows tagged with one are never rolled (topics.ts). */
  lineTopics?: string[]
  /** Veils from the topic list: rows tagged with one are rolled offscreen. */
  veilTopics?: string[]
}

/** Narrative continuity notes preserved across sessions/conversations so voice, relationships, and micro-scene details stay crisp. */
export interface CampaignContinuity {
  /** Exact immediate scene anchor: spot, time of day, hidden gear, active constraints. */
  sceneAnchor?: string
  /** Character/NPC speech & voice quirks keyed by name (merged across checkpoints; empty string deletes). */
  voiceNotes?: Record<string, string>
  /** Party & NPC relationship dynamics keyed by pair/label, e.g. "Kai <-> Milo" (merged across checkpoints; empty string deletes). */
  relationships?: Record<string, string>
  /** Informal promises, debts, standing orders, and running threads not tracked as formal quests. */
  openPromises?: string[]
}

export interface CloseSessionOptions {
  sceneAnchor?: string
  voiceNotes?: Record<string, string>
  relationships?: Record<string, string>
  openPromises?: string[]
  chaosDelta?: -1 | 1
}

export interface CampaignOptions {
  name: string
  /** Defaults to "". The one thing worth reading first when picking a session back up. */
  currentSummary?: string
  quests?: Quest[]
  npcs?: NPC[]
  locations?: Location[]
  log?: LogEntry[]
  /** Names of Characters (see character.ts) traveling as the party -- companions get a `persona` set. Defaults to []. */
  partyMembers?: string[]
  /** The player's session-zero answer on darkness and lethality, verbatim. Unset until asked. */
  stakes?: string
  linesAndVeils?: LinesAndVeils
  /** The DM's recap of the last session, written by close_session -- the "previously on" for the next. */
  lastSessionRecap?: string
  /** Defaults to []. */
  secrets?: Secret[]
  /** Oracle chaos, 1-9: the percent chance an oracle roll also triggers a random event. Unset means DEFAULT_CHAOS. */
  chaos?: number
  /** encounter_check's memory: tempo, danger counter, lull, recent monster types. Unset until first used. */
  encounterClock?: EncounterClock
  /** The seed's tone, so a successor threat fits the campaign. Older saves read it from the premise log line. */
  tone?: CampaignTone
  /** What wanders the campaign's lands when neither a type nor the location says otherwise (see Location.wanderers). */
  wanderers?: string[]
  /** The chance (0-1) a new arc gets a MacGuffin (mcguffin.ts's rollArcMcGuffin). Unset means DEFAULT_MCGUFFIN_CHANCE. */
  mcguffinChance?: number
  /** Narrative continuity memory (scene anchor, voice notes, relationships, open promises) shown in campaignBrief. */
  continuity?: CampaignContinuity
  /** Campaign setting / region, e.g. "Forgotten Realms — Sword Coast". Shown in campaignBrief when set. */
  setting?: string
  /** In-game Forgotten Realms Calendar of Harptos clock (year, dayOfYear, hour, minute, weather). */
  worldClock?: WorldClock
  /** Exploration pointcrawl atlas: nested maps, pins, routes, custom map art refs, and party position. */
  atlas?: CampaignAtlas
}

/** A threat's pieces as they join a campaign: its villain and allies, places, quest (with escalation stages) and secrets. */
export interface CampaignArc {
  npcs: NPC[]
  locations: Location[]
  quest: Quest
  secrets: string[]
}

/** Index of the record named `name`: exact first, else ignoring case and spacing ("grash  ironjaw" finds "Grash Ironjaw"). */
function indexNamed(list: { name: string }[], name: string): number {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ")
  const exact = list.findIndex(r => r.name === name)
  return exact !== -1 ? exact : list.findIndex(r => norm(r.name) === norm(name))
}

/** An upsert's "not found, and too little to create it" error, naming the closest existing entry. */
function missing(kind: string, name: string, names: string[], needs: string): Error {
  const near = fuzzyMatch(name, names)
  return new Error(`${kind} "${name}" not found${near ? ` (did you mean "${near}"?)` : ""}. Creating it needs ${needs}.`)
}

const definedOnly = <T extends object>(fields: T): Partial<T> =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>

export class Campaign {
  name: string
  currentSummary: string
  quests: Quest[]
  npcs: NPC[]
  locations: Location[]
  log: LogEntry[]
  partyMembers: string[]
  stakes?: string
  linesAndVeils?: LinesAndVeils
  lastSessionRecap?: string
  secrets: Secret[]
  chaos?: number
  encounterClock?: EncounterClock
  tone?: CampaignTone
  wanderers?: string[]
  mcguffinChance?: number
  continuity?: CampaignContinuity
  setting?: string
  worldClock?: WorldClock
  atlas?: CampaignAtlas

  constructor(options: CampaignOptions) {
    if (options.name.trim() === "") {
      throw new Error("Campaign name can't be empty.")
    }

    this.name = options.name
    this.currentSummary = options.currentSummary ?? ""
    // Saves from before Quest.kind: a progress track is a MacGuffin's, a named villain drives a villain's quest.
    this.quests = (options.quests ?? []).map(q => (q.kind || !(q.progress || q.villain) ? q : { ...q, kind: q.progress ? "mcguffin" : "villain" }))
    this.npcs = options.npcs ?? []
    this.locations = (options.locations ?? []).map(l => (l.wanderers === undefined ? l : { ...l, wanderers: wandererList(l.wanderers) }))
    this.log = options.log ?? []
    this.partyMembers = options.partyMembers ?? []
    this.stakes = options.stakes
    this.linesAndVeils = options.linesAndVeils
    this.lastSessionRecap = options.lastSessionRecap
    this.secrets = options.secrets ?? []
    // Clamp rather than throw, so a hand-edited save still loads.
    this.chaos = options.chaos === undefined ? undefined : Math.min(9, Math.max(1, Math.round(options.chaos)))
    this.encounterClock = normalizeClock(options.encounterClock)
    this.tone = options.tone ?? toneFromPremise(this.log)
    if (options.wanderers !== undefined) this.wanderers = wandererList(options.wanderers)
    // Clamp rather than throw, so a hand-edited save still loads.
    if (typeof options.mcguffinChance === "number" && Number.isFinite(options.mcguffinChance)) this.mcguffinChance = Math.min(1, Math.max(0, options.mcguffinChance))
    this.continuity = normalizeContinuity(options.continuity)
    if (typeof options.setting === "string" && options.setting.trim()) this.setting = options.setting.trim()
    this.worldClock = normalizeWorldClock(options.worldClock)
    this.atlas = normalizeAtlas(options.atlas)
  }

  /** Sets or clears the campaign's setting/region label (e.g. "Forgotten Realms — Sword Coast"). */
  setSetting(setting: string): void {
    const trimmed = setting.trim()
    this.setting = trimmed || undefined
  }

  /** Initializes or updates the campaign's Calendar of Harptos world clock. */
  setWorldClock(input: SetWorldClockInput): WorldClock {
    this.worldClock = setCalendarClock(this.worldClock, input)
    return this.worldClock
  }

  /** Advances the campaign's Calendar of Harptos world clock; throws if not initialized yet. */
  advanceWorldClock(input: AdvanceWorldClockInput): AdvanceWorldClockResult {
    if (!this.worldClock) {
      throw new Error("Campaign time isn't set yet. Initialize it with set_time (Calendar of Harptos) first.")
    }
    const result = advanceCalendarClock(this.worldClock, input)
    this.worldClock = result.clock
    return result
  }

  /** Sets the chance a new arc gets a MacGuffin, 0 to 1. */
  setMcGuffinChance(chance: number): void {
    if (!Number.isFinite(chance) || chance < 0 || chance > 1) throw new Error(`mcguffinChance must be from 0 to 1, got ${chance}.`)
    this.mcguffinChance = chance
  }

  /** Adds a new threat mid-campaign; an NPC or location already in the record is kept as it is. */
  addArc(arc: CampaignArc): void {
    for (const npc of arc.npcs) if (!this.npcs.some(n => n.name === npc.name)) this.npcs.push(npc)
    for (const location of arc.locations) if (!this.locations.some(l => l.name === location.name)) this.locations.push(location)
    this.addQuest(arc.quest)
    for (const text of arc.secrets) this.addSecret(text)
  }

  /** Changes the encounter tempo, keeping the danger counter, and logs it. Returns the previous tempo. */
  setTempo(tempo: Tempo): Tempo {
    const clock = this.encounterClock ?? newClock()
    const previous = clock.tempo
    this.encounterClock = { ...clock, tempo }
    if (previous !== tempo) this.addLogEntry(`Encounter tempo: ${previous} → ${tempo}`)
    return previous
  }

  /** Sets oracle chaos: 1 (calm, rare random events) to 9 (spiralling, frequent ones). */
  setChaos(chaos: number): void {
    if (!Number.isInteger(chaos) || chaos < 1 || chaos > 9) {
      throw new Error(`Chaos must be a whole number from 1 to 9, got ${chaos}.`)
    }
    this.chaos = chaos
  }

  /** Records session-zero answers; omitted parts keep their current value. Entries naming a content topic (id or label) are kept as topics. */
  setStakes(updates: { stakes?: string; lines?: string[]; veils?: string[] }): void {
    if (updates.stakes !== undefined) this.stakes = updates.stakes
    if (updates.lines === undefined && updates.veils === undefined) return
    const current = this.linesAndVeils ?? { lines: [], veils: [] }
    const lines = updates.lines ? splitTopics(updates.lines) : { free: current.lines, topics: current.lineTopics ?? [] }
    const veils = updates.veils ? splitTopics(updates.veils) : { free: current.veils, topics: current.veilTopics ?? [] }
    this.linesAndVeils = {
      lines: lines.free,
      veils: veils.free,
      ...(lines.topics.length ? { lineTopics: lines.topics } : {}),
      ...(veils.topics.length ? { veilTopics: veils.topics } : {}),
    }
  }

  /** Ends a session: stores the recap for next time, optionally replaces the summary, merges continuity notes (scene anchor, voice notes, relationships, open promises), nudges chaos if requested, opens every threat to move again, and logs it. */
  closeSession(recap: string, summary?: string, options?: CloseSessionOptions): LogEntry {
    this.lastSessionRecap = recap
    if (summary !== undefined) this.currentSummary = summary
    if (options) {
      const next: CampaignContinuity = {
        ...(this.continuity ?? {}),
        ...(this.continuity?.voiceNotes ? { voiceNotes: { ...this.continuity.voiceNotes } } : {}),
        ...(this.continuity?.relationships ? { relationships: { ...this.continuity.relationships } } : {}),
        ...(this.continuity?.openPromises ? { openPromises: [...this.continuity.openPromises] } : {}),
      }
      if (options.sceneAnchor !== undefined) {
        const trimmed = options.sceneAnchor.trim()
        if (trimmed) next.sceneAnchor = trimmed
        else delete next.sceneAnchor
      }
      if (options.voiceNotes !== undefined) {
        next.voiceNotes = mergeNotesMap(next.voiceNotes, options.voiceNotes)
      }
      if (options.relationships !== undefined) {
        next.relationships = mergeNotesMap(next.relationships, options.relationships)
      }
      if (options.openPromises !== undefined) {
        const cleaned = options.openPromises.map(p => p.trim()).filter(Boolean)
        if (cleaned.length) next.openPromises = cleaned
        else delete next.openPromises
      }
      this.continuity = normalizeContinuity(next)
      if (options.chaosDelta !== undefined) {
        const prev = this.chaos ?? DEFAULT_CHAOS
        this.setChaos(Math.min(9, Math.max(1, prev + options.chaosDelta)))
      }
    }
    for (const quest of this.quests) delete quest.movedThisSession
    return this.addLogEntry(`Session recap: ${recap}`)
  }

  /** XP awards (award_xp's and the server's quest pay) logged since the last session recap. */
  xpAwardsThisSession(): number {
    let count = 0
    for (let i = this.log.length - 1; i >= 0 && !this.log[i].text.startsWith("Session recap: "); i--) {
      if (this.log[i].text.startsWith(XP_AWARD_PREFIX)) count++
    }
    return count
  }

  addSecret(text: string): Secret {
    const secret = { text, revealed: false }
    this.secrets.push(secret)
    return secret
  }

  /** Marks the unrevealed secret best matching `text` as revealed. */
  revealSecret(text: string): Secret {
    const hidden = this.secrets.filter(s => !s.revealed)
    const exact = hidden.find(s => s.text === text)
    // fuzzyMatch would pick the shortest of several containing secrets; a reveal has no undo, so ask instead.
    const containing = hidden.filter(s => s.text.toLowerCase().includes(text.trim().toLowerCase()))
    if (!exact && containing.length > 1) {
      throw new Error(`"${text}" matches ${containing.length} unrevealed secrets: ${containing.map(s => `"${s.text}"`).join(", ")}. Give more of the text.`)
    }
    const match = exact ?? hidden.find(s => s.text === fuzzyMatch(text, hidden.map(h => h.text)))
    if (!match) {
      throw new Error(`No unrevealed secret matches "${text}". Unrevealed: ${hidden.map(s => `"${s.text}"`).join(", ") || "none"}.`)
    }
    match.revealed = true
    return match
  }

  /** Overwrites the current "where we are" summary -- not accumulated, replaced each time. */
  setSummary(text: string): void {
    this.currentSummary = text
  }

  /** Appends a timestamped entry to the campaign's history. */
  addLogEntry(text: string): LogEntry {
    const entry: LogEntry = { timestamp: new Date().toISOString(), text }
    this.log.push(entry)
    return entry
  }

  addQuest(quest: Quest): void {
    if (this.quests.some(q => q.name === quest.name)) {
      throw new Error(`Quest "${quest.name}" already exists. Use updateQuest instead.`)
    }
    if (quest.escalationStages?.length === 0) {
      // An empty arc is no arc: a stage into zero stages would make every updateQuest throw.
      const { escalationStages: _stages, escalationStage: _stage, ...rest } = quest
      quest = rest
    }
    this.quests.push(quest)
  }

  /** Names already in play (NPCs, places, party), which a rolled NPC name shouldn't echo. */
  namesInPlay(): string[] {
    return [...this.npcs.map(n => n.name), ...this.locations.map(l => l.name), ...this.partyMembers]
  }

  /** The quest named `name`, exactly or by fuzzy match, for get_campaign's quest: view. */
  findQuest(name: string): Quest {
    const quest = this.quests.find(q => q.name === name) ?? this.quests.find(q => q.name === fuzzyMatch(name, this.quests.map(q => q.name)))
    if (!quest) throw new Error(`No quest matches "${name}". Quests: ${this.quests.map(q => `"${q.name}"`).join(", ") || "none"}.`)
    return quest
  }

  updateQuest(name: string, updates: Partial<Omit<Quest, "name">>): Quest {
    const quest = this.quests.find(q => q.name === name)
    if (!quest) {
      throw new Error(`Quest "${name}" not found.`)
    }
    const defined = Object.fromEntries(
      Object.entries(updates).filter(([, value]) => value !== undefined),
    )
    const merged = { ...quest, ...defined } as Quest
    const progress = merged.progress
    if (progress && merged.status !== "active" && quest.status === "active" && progress.marked < progress.needed) {
      throw new Error(
        `"${name}" can't end decisively yet: ${progress.marked} of ${progress.needed} milestones marked. Mark one with upsert_quest milestone: true when the party makes real headway.`,
      )
    }
    if (merged.escalationStage !== undefined) {
      const stageCount = merged.escalationStages?.length ?? 0
      if (stageCount === 0 || merged.escalationStage < 1 || merged.escalationStage > stageCount) {
        throw new Error(
          `escalationStage ${merged.escalationStage} is out of range for "${name}"'s ${stageCount} escalation stages.`,
        )
      }
    }
    if (quest.signsShown && defined.escalationStage !== undefined && defined.escalationStage !== quest.escalationStage) defined.signsShown = 0
    Object.assign(quest, defined)
    return quest
  }

  /** Marks one milestone on a quest's progress track (never past `needed`). */
  markMilestone(name: string): Quest {
    const quest = this.quests.find(q => q.name === name)
    if (!quest) throw new Error(`Quest "${name}" not found.`)
    if (!quest.progress) throw new Error(`Quest "${name}" has no progress track.`)
    quest.progress = { ...quest.progress, marked: Math.min(quest.progress.needed, quest.progress.marked + 1) }
    return quest
  }

  removeQuest(name: string): void {
    const index = indexNamed(this.quests, name)
    if (index === -1) {
      throw new Error(`Quest "${name}" not found.`)
    }
    this.quests.splice(index, 1)
  }

  addNPC(npc: NPC): void {
    if (this.npcs.some(n => n.name === npc.name)) {
      throw new Error(`NPC "${npc.name}" already exists. Use updateNPC instead.`)
    }
    this.npcs.push(npc)
  }

  updateNPC(name: string, updates: Partial<Omit<NPC, "name">>): NPC {
    const npc = this.npcs.find(n => n.name === name)
    if (!npc) {
      throw new Error(`NPC "${name}" not found.`)
    }
    // Only apply keys with defined values -- an explicit `undefined` (e.g. an
    // untouched optional field from a tool call) must not blank out an existing value.
    const defined = Object.fromEntries(
      Object.entries(updates).filter(([, value]) => value !== undefined),
    )
    Object.assign(npc, defined)
    return npc
  }

  removeNPC(name: string): void {
    const index = indexNamed(this.npcs, name)
    if (index === -1) {
      throw new Error(`NPC "${name}" not found.`)
    }
    this.npcs.splice(index, 1)
  }

  addLocation(location: Location): void {
    if (this.locations.some(l => l.name === location.name)) {
      throw new Error(`Location "${location.name}" already exists. Use updateLocation instead.`)
    }
    this.locations.push(location)
  }

  updateLocation(name: string, updates: Partial<Omit<Location, "name">>): Location {
    const location = this.locations.find(l => l.name === name)
    if (!location) {
      throw new Error(`Location "${name}" not found.`)
    }
    const defined = Object.fromEntries(
      Object.entries(updates).filter(([, value]) => value !== undefined),
    )
    Object.assign(location, defined)
    return location
  }

  /**
   * upsert_quest: updates the quest named `name` (defined fields only; milestone marks one first),
   * or creates it when absent, which needs notes. escalationStages is for creation only.
   */
  upsertQuest(
    name: string,
    fields: { status?: Quest["status"]; notes?: string; escalationStages?: string[]; escalationStage?: number; milestone?: boolean },
  ): { created: boolean; quest: Quest } {
    const { milestone, escalationStages, ...updates } = fields
    const existing = this.quests[indexNamed(this.quests, name)]
    if (existing) {
      name = existing.name
      if (escalationStages) throw new Error(`escalationStages is set when "${name}" is created; advance it with escalationStage.`)
      if (milestone) this.markMilestone(name)
      return { created: false, quest: this.updateQuest(name, updates) }
    }
    if (fields.notes === undefined || milestone) throw missing("Quest", name, this.quests.map(q => q.name), "notes")
    const quest: Quest = { name, status: fields.status ?? "active", notes: fields.notes }
    if (escalationStages?.length) {
      quest.escalationStages = escalationStages
      quest.escalationStage = 1
    }
    this.addQuest(quest)
    // Validated against the new quest's stages; on failure, take the half-made quest back out.
    if (fields.escalationStage !== undefined) {
      try {
        this.updateQuest(name, { escalationStage: fields.escalationStage })
      } catch (error) {
        this.removeQuest(name)
        throw error
      }
    }
    return { created: true, quest }
  }

  /** upsert_npc: updates the NPC named `name` (defined fields only), or creates it when absent, which needs description and disposition. */
  upsertNPC(name: string, fields: Partial<Omit<NPC, "name">>): { created: boolean; npc: NPC } {
    const existing = this.npcs[indexNamed(this.npcs, name)]
    if (existing) return { created: false, npc: this.updateNPC(existing.name, fields) }
    if (fields.description === undefined || fields.disposition === undefined) {
      throw missing("NPC", name, this.npcs.map(n => n.name), "description and disposition")
    }
    const npc = { name, ...definedOnly(fields) } as NPC
    this.addNPC(npc)
    return { created: true, npc }
  }

  /** upsert_location: updates the location named `name` (defined fields only), or creates it when absent, which needs a description. */
  upsertLocation(name: string, fields: Partial<Omit<Location, "name">>): { created: boolean; location: Location } {
    const existing = this.locations[indexNamed(this.locations, name)]
    if (existing) return { created: false, location: this.updateLocation(existing.name, fields) }
    if (fields.description === undefined) throw missing("Location", name, this.locations.map(l => l.name), "a description")
    const location = { name, ...definedOnly(fields) } as Location
    this.addLocation(location)
    return { created: true, location }
  }

  removeLocation(name: string): void {
    const index = indexNamed(this.locations, name)
    if (index === -1) {
      throw new Error(`Location "${name}" not found.`)
    }
    this.locations.splice(index, 1)
  }

  /**
   * Discards all but the most recent keepLastN log entries. Never automatic -- the AI/DM decides
   * when to call this, ideally after capturing what matters in currentSummary via setSummary, so
   * nothing important is lost silently.
   */
  trimLog(keepLastN: number): { removed: number; remaining: number } {
    if (keepLastN < 0) {
      throw new Error(`keepLastN can't be negative, got ${keepLastN}.`)
    }
    const removed = Math.max(0, this.log.length - keepLastN)
    // slice(-0) is slice(0) (the whole array) in JS, not [] -- keepLastN: 0 needs its own case.
    this.log = keepLastN === 0 ? [] : this.log.slice(-keepLastN)
    return { removed, remaining: this.log.length }
  }

  /** Adds a character (by name) to the traveling party. Throws if already listed -- catches an accidental double-add. */
  addPartyMember(name: string): void {
    if (this.partyIndex(name) !== -1) {
      throw new Error(`"${name}" is already in the party.`)
    }
    this.partyMembers.push(name)
  }

  /** Removes a character (by name) from the traveling party. Throws if not listed. */
  removePartyMember(name: string): void {
    const index = this.partyIndex(name)
    if (index === -1) {
      throw new Error(`"${name}" is not in the party.`)
    }
    this.partyMembers.splice(index, 1)
  }

  hasPartyMember(name: string): boolean {
    return this.partyIndex(name) !== -1
  }

  /** Same identity as the character files: "Grog" and "grog" are one member. */
  private partyIndex(name: string): number {
    const slug = slugifyName(name, "Character")
    return this.partyMembers.findIndex(member => slugifyName(member, "Character") === slug)
  }

  static fromJSON(json: CampaignOptions): Campaign {
    return new Campaign(json)
  }

  toJSON(): CampaignOptions {
    return {
      name: this.name,
      currentSummary: this.currentSummary,
      quests: this.quests,
      npcs: this.npcs,
      locations: this.locations,
      log: this.log,
      partyMembers: this.partyMembers,
      stakes: this.stakes,
      linesAndVeils: this.linesAndVeils,
      lastSessionRecap: this.lastSessionRecap,
      secrets: this.secrets,
      chaos: this.chaos,
      encounterClock: this.encounterClock,
      tone: this.tone,
      wanderers: this.wanderers,
      mcguffinChance: this.mcguffinChance,
      ...(this.continuity ? { continuity: this.continuity } : {}),
      ...(this.setting ? { setting: this.setting } : {}),
      ...(this.worldClock ? { worldClock: this.worldClock } : {}),
      ...(this.atlas ? { atlas: this.atlas } : {}),
    }
  }
}

/**
 * What a DM needs to pick a session back up, at a fraction of the full record's size: stakes and
 * limits, the summary and last recap, active quests, NPC/location names (with disposition and
 * motive), unrevealed secrets, the party's live status, and the last few log entries.
 */
/** Prefix of a log entry recording a DM ruling: something granted or allowed outside the rules (campaignStore's logRuling). */
export const RULING_PREFIX = "DM ruling: "

/** The campaign's lines and veils, when any are set: replies that roll content carry them, as the oracle's do. */
export function campaignConstraints(campaign: Pick<Campaign, "linesAndVeils">): LinesAndVeils | undefined {
  const l = campaign.linesAndVeils
  return l && (l.lines.length || l.veils.length || l.lineTopics?.length || l.veilTopics?.length) ? l : undefined
}

/** A new arc's chance of a MacGuffin when the campaign sets none: 1 in 2 (to revisit after a few campaigns). */
export const DEFAULT_MCGUFFIN_CHANCE = 0.5

/** Prefix of party.ts's awardXP log entries, counted by close_session. */
export const XP_AWARD_PREFIX = "XP award ("

/** A saved wanderers list made safe: non-empty strings only. */
const wandererList = (xs: unknown): string[] => (Array.isArray(xs) ? xs.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [])

/** Case-insensitive merge for keyed note maps (voiceNotes/relationships); empty/whitespace value removes an entry. */
function mergeNotesMap(existing: Record<string, string> | undefined, updates: Record<string, string>): Record<string, string> | undefined {
  const result: Record<string, string> = existing ? { ...existing } : {}
  for (const [rawKey, rawVal] of Object.entries(updates)) {
    const key = rawKey.trim()
    if (!key) continue
    const matchKey = Object.keys(result).find(k => k.toLowerCase() === key.toLowerCase())
    const val = rawVal.trim()
    if (!val) {
      if (matchKey) delete result[matchKey]
    } else {
      result[matchKey ?? key] = val
    }
  }
  return Object.keys(result).length ? result : undefined
}

/** Clean empty fields out of a CampaignContinuity object; returns undefined when completely empty. */
function normalizeContinuity(raw: CampaignContinuity | undefined): CampaignContinuity | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const out: CampaignContinuity = {}
  if (typeof raw.sceneAnchor === "string" && raw.sceneAnchor.trim()) out.sceneAnchor = raw.sceneAnchor.trim()
  if (raw.voiceNotes && typeof raw.voiceNotes === "object") {
    const merged = mergeNotesMap(undefined, raw.voiceNotes)
    if (merged) out.voiceNotes = merged
  }
  if (raw.relationships && typeof raw.relationships === "object") {
    const merged = mergeNotesMap(undefined, raw.relationships)
    if (merged) out.relationships = merged
  }
  if (Array.isArray(raw.openPromises)) {
    const cleaned = raw.openPromises.filter((p): p is string => typeof p === "string" && p.trim() !== "").map(p => p.trim())
    if (cleaned.length) out.openPromises = cleaned
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * What wanders where the party is, for a roll without a type: the named location's list, else the campaign's (undefined: anything).
 * Throws on a location name the campaign doesn't track, so a typo can't silently widen the roll.
 */
export function wanderersFor(campaign: Pick<Campaign, "locations" | "wanderers">, location?: string): string[] | undefined {
  if (location !== undefined) {
    const place = campaign.locations[indexNamed(campaign.locations, location)]
    if (!place) {
      const near = fuzzyMatch(location, campaign.locations.map(l => l.name))
      throw new Error(`Location "${location}" isn't in the campaign${near ? ` (did you mean "${near}"?)` : ""}. Add it with upsert_location, or omit location.`)
    }
    if (place.wanderers?.length) return place.wanderers
  }
  return campaign.wanderers?.length ? campaign.wanderers : undefined
}

/** How much active quests that draw trouble (a MacGuffin's pull) add to encounter_check's fight chance: 2 in 20 each. */
export function questPull(campaign: Pick<Campaign, "quests">): number {
  return 2 * campaign.quests.filter(q => q.status === "active" && q.pull).length
}

export function isActiveThreat(quest: Quest): boolean {
  return quest.status === "active" && (quest.escalationStages?.length ?? 0) > 0
}

/** The tone loadCampaignSeed wrote into the premise log line ("Campaign premise (seed x, tone y)"), for saves made before the tone field. */
function toneFromPremise(log: LogEntry[]): CampaignTone | undefined {
  const tone = log[0]?.text.match(/^Campaign premise \(seed [^,]+, tone ([a-z-]+)\)/)?.[1]
  return CAMPAIGN_TONES.includes(tone as CampaignTone) ? (tone as CampaignTone) : undefined
}

const DEAD = /\b(dead|slain|killed|destroyed|executed|deceased|defeated)\b/i
const LEADS_DEAD = /^\s*(dead|slain|killed|destroyed|executed|deceased|defeated)\b/i

/**
 * Whether an NPC is marked dead or defeated: a death word anywhere in lastSeen (where end_encounter writes one), or
 * leading the disposition ("slain by the party"). The description is backstory ("rather than killed by it"), never read.
 */
export function isDefeatedNPC(npc: NPC): boolean {
  return DEAD.test(npc.lastSeen ?? "") || LEADS_DEAD.test(npc.disposition)
}

/** Whether a disposition leads with a friendly word; "guarded ..., loyal to regulars" or "no friend of the crown" doesn't. */
export function isFriendly(disposition: string): boolean {
  return /^\s*(friend|friendly|ally|allied|loyal)\b/i.test(disposition)
}

/** The brief's NPCs: the living ones, at most BRIEF_NPCS, those tied to an active quest first, then the newest; the rest only counted. */
const BRIEF_NPCS = 12
function briefNPCs(campaign: Campaign) {
  const active = campaign.quests.filter(q => q.status === "active")
  const tied = (n: NPC) => active.some(q => q.villain === n.name || [q.notes, ...(q.escalationStages ?? [])].some(t => t.includes(n.name)))
  const living = campaign.npcs.filter(n => !isDefeatedNPC(n))
  // Newest first: the record appends new NPCs, and upsert_npc keeps an NPC in place, so a later index is a later arrival.
  const ranked = [...living.filter(tied), ...living.filter(n => !tied(n)).reverse()]
  const shown = ranked.slice(0, BRIEF_NPCS)
  return {
    npcs: shown.map(n => ({
      name: n.name,
      ...(n.nameKnown === false ? { nameKnown: false, ...(n.alias ? { alias: n.alias } : {}) } : {}),
      disposition: n.disposition,
      ...(n.motive ? { motive: n.motive } : {}),
      ...(n.lastSeen ? { lastSeen: n.lastSeen } : {}),
    })),
    ...(ranked.length > shown.length ? { npcsOmitted: ranked.length - shown.length } : {}),
  }
}

const escalationLine = (q: Quest) => `${q.escalationStage}/${q.escalationStages!.length}: ${q.escalationStages![q.escalationStage! - 1]}`

export function campaignBrief<R>(campaign: Campaign, partyRoster: R[], recentLogCount = 5) {
  const partyLoc = campaign.atlas?.partyLocation
  const partyMap = partyLoc ? campaign.atlas?.maps.find(m => m.id === partyLoc.mapId) : undefined
  const partyPin = partyMap?.pins.find(p => p.id === partyLoc?.pinId)
  return {
    name: campaign.name,
    ...(campaign.setting ? { setting: campaign.setting } : {}),
    ...(campaign.worldClock ? { worldClock: worldClockView(campaign.worldClock) } : {}),
    ...(partyMap && partyPin ? { partyLocation: { map: partyMap.name, mapId: partyMap.id, pin: partyPin.name, pinId: partyPin.id } } : {}),
    stakes: campaign.stakes ?? null,
    linesAndVeils: campaign.linesAndVeils ?? null,
    chaos: campaign.chaos ?? DEFAULT_CHAOS,
    encounterClock: encounterClockView(campaign.encounterClock ?? newClock(), questPull(campaign)),
    currentSummary: campaign.currentSummary,
    lastSessionRecap: campaign.lastSessionRecap ?? null,
    ...(campaign.continuity ? { continuity: campaign.continuity } : {}),
    // Zero means the story has no engine: encounter_check's next story-thread result rolls a successor.
    activeThreats: campaign.quests.filter(isActiveThreat).length,
    activeQuests: campaign.quests
      .filter(q => q.status === "active")
      .map(q => ({
        name: q.name,
        ...(q.escalationStages && q.escalationStage ? { escalation: escalationLine(q) } : {}),
        ...(q.progress ? { progress: q.progress } : {}),
        ...(q.partOf ? { partOf: q.partOf } : {}),
        // Only the first line: seed notes split paragraphs with blank lines, MacGuffin notes with single newlines. get_campaign quest: has the rest.
        notes: q.notes.split("\n")[0],
      })),
    ...briefNPCs(campaign),
    locations: campaign.locations.map(l => l.name),
    // The clue list stays in detail "full"; the brief only needs the truth itself.
    unrevealedSecrets: campaign.secrets.filter(s => !s.revealed).map(s => s.text.replace(/ Clues: .*$/s, "")),
    partyRoster,
    // Rulings are an audit trail, not story: keep them out of the session brief.
    recentLog: campaign.log.filter(e => !e.text.startsWith(RULING_PREFIX)).slice(-recentLogCount),
    logTotalCount: campaign.log.length,
  }
}
