import {
  addConditionToList,
  removeConditionFromList,
  type Condition,
} from "./character.js"
import { fuzzyMatch } from "./fuzzyMatch.js"
import { normalizeTokenSize, tokenOccupiedSpan } from "./map/geometry.js"
import type { AoeTemplate, BattleMapState, FogRect, GridPosition, MapObject } from "./map/types.js"

/**
 * A combatant's position relative to whoever's turn it was when last declared, DM-declared -- see
 * Encounter.setZone. Not automatically re-anchored: once declared, the label doesn't track whose
 * turn it currently is, so a value declared on one combatant's turn can read as stale relative to
 * a later turn's actor, same as it can go stale if the combatant simply repositions. A reader
 * shouldn't assume "melee"/"near"/"far" is still accurate once the turn has moved on from whoever
 * it was declared against.
 */
export type Zone = "melee" | "near" | "far"

export interface Combatant {
  name: string
  ac: number
  hp: number
  maxHp: number
  initiative: number
  isPersistedCharacter: boolean
  xp: number
  /** The SRD monster this combatant resolves to, if any -- lets other tools (e.g. resistance lookups) trace back to its cached stat block. */
  monsterName?: string
  /** Free-text allegiance label (e.g. "party"/"enemies"). Drives isCombatOver(); otherwise purely informational. */
  team?: string
  /**
   * Snapshotted from Character.conditions at start_encounter for a persisted combatant, kept in
   * sync by next_turn's tick (see index.ts). An ad-hoc/monster combatant starts with none, but can
   * gain them via `Encounter.addCondition`/`removeCondition` -- next_turn ticks those down too
   * (via `tickConditionsList`), just without a backing Character to persist them to.
   */
  conditions?: Condition[]
  /**
   * DM-declared position, undefined until first declared via Encounter.setZone. Never
   * auto-derived; encounter_attack reads a target's "melee" zone as within 5 ft (character_attack
   * doesn't). Persists across turns until explicitly re-declared; can go stale both if
   * the combatant repositions and if the active turn simply moves on to someone else (see Zone).
   */
  zone?: Zone
  /**
   * Size category (e.g. "Small", "Medium"), for a size-aware visual cue -- sourced at
   * start_encounter from the SRD monster's `size` field (monster-backed) or the persisted
   * character's species SIZE trait (persisted-character-backed). Undefined for a fully ad-hoc
   * combatant, or when the source lookup fails/is ambiguous (best-effort, see index.ts).
   */
  sizeCategory?: string
  /** A persisted character who has died (synced from Character.isDead()). A downed-but-alive character still gets turns, to roll death saves. */
  isDead?: boolean
  /** A persisted character's temporary HP (synced from Character.tempHP), shown by the encounter view. */
  tempHp?: number
  /** Source label for temporary HP (synced from Character.tempHPSource, e.g. "Heroism", "False Life"). */
  tempHpSource?: string
  /** Active concentration spell (synced from Character.concentration, e.g. "Bless", "Sleep"). */
  concentratingOn?: string
  /** Set once the body has been searched (loot_creature), so it can't be looted twice. */
  looted?: boolean
  /** What this combatant has spent since its turn began; undefined is a fresh turn. Reset when its next turn starts. */
  turnState?: TurnState
  /** Recharge actions (a breath weapon) used and not yet recharged; each rolls to come back at the start of this combatant's turn. */
  recharging?: string[]
  /** Per-day actions ("1/day", "recharge after rest") used this fight, by name; each allows its number of uses per fight. */
  uses?: Record<string, number>
  /** Optional walking speed in feet (synced from Character.effectiveSpeed() or SRD monster walk speed; defaults to 30). */
  speed?: number
  /** Optional 2D battle-map grid position (top-left cell occupied by this combatant's footprint). */
  position?: GridPosition
  /** Tabletop-faithful intel observed or studied by the party during this fight (AC bounds, witnessed actions, observed defenses, Study notes). */
  intel?: CombatantIntel
}

/** Player-discovered combat knowledge for an enemy (persisted in the encounter snapshot). */
export interface CombatantIntel {
  /** Custom observable gear/appearance tags supplied at encounter start or Study. */
  visibleGear?: string[]
  /** Highest missed attack total + 1 (non-nat-1, cover-adjusted) -> AC is at least this value. */
  knownAcMin?: number
  /** Lowest hitting attack total (non-nat-20, cover-adjusted) -> AC is at most this value. */
  knownAcMax?: number
  /** True once a Study check or class feature explicitly revealed exact AC. */
  exactAcKnown?: boolean
  /** True once a Study check or class feature explicitly revealed exact movement speed(s). */
  exactSpeedKnown?: boolean
  /** Highest distance (ft) this combatant has been observed moving in a single turn. */
  observedMaxMoveFt?: number
  /** Attack, spell, or special action names witnessed in play (or revealed via Study). */
  observedActions?: string[]
  /** Damage types observed (from attacks) or revealed (via Study) as resisted. */
  observedResistances?: string[]
  /** Damage types observed (from attacks) or revealed (via Study) as immune. */
  observedImmunities?: string[]
  /** Damage types observed (from attacks) or revealed (via Study) as vulnerable. */
  observedVulnerabilities?: string[]
  /** Special abilities or reactions revealed via Study (e.g. "Pack Tactics", "Parry"). */
  revealedTraits?: string[]
  /** True once all stat-block damage defenses were revealed via Study (even if none). */
  defensesStudied?: boolean
  /** Free-form lore or tactical notes uncovered by Study checks. */
  notes?: string[]
}

/** One turn's action economy (see encounterService's spendTurnCost). */
export interface TurnState {
  actionUsed?: boolean
  bonusUsed?: boolean
  reactionUsed?: boolean
  /** Attacks still owed by an Attack action already taken this turn (Extra Attack, Multiattack). */
  attacksLeft?: number
  /** The one action taken this turn when it covers several targets (a breath weapon, a spell): repeat calls for it are free. */
  actionName?: string
  /** A spell slot was spent on this turn: 2024 allows one per turn (reactions off-turn aside). */
  slotUsed?: boolean
  /** Accumulated movement spent in feet during this combatant's current turn (resets on nextTurn). */
  movementUsedFt?: number
}

/** Most recent movement path for a combatant, rendered as a subtle ghost trail on the 2D Battle Map. */
export interface MovementTrail {
  round: number
  points: GridPosition[]
  totalFt: number
}

/** Compact combat activity entry displayed in the Battle Map's Recent Actions ticker. */
export interface CombatEvent {
  round: number
  actor: string
  kind: "move" | "attack" | "spell" | "damage" | "heal" | "condition"
  summary: string
  target?: string
}

/** One entry in `Encounter.upcomingTurns()`'s lookahead queue. */
export interface UpcomingTurn {
  combatant: Combatant
  /** Absolute round number this turn falls in. */
  round: number
  /** True when this entry is the first turn of a new round, relative to the previous entry (or the current turn for the first entry). */
  startsNewRound: boolean
}

export interface EncounterSnapshot {
  combatants: Combatant[]
  turnIndex: number
  round: number
  version: number
  battleMap?: BattleMapState
  lastMoves?: Record<string, MovementTrail>
  recentEvents?: CombatEvent[]
}

export class Encounter {
  combatants: Combatant[]
  turnIndex: number
  round: number
  /** Monotonic counter bumped by every mutating method below, so callers can detect state changes cheaply without diffing the full encounter. */
  version: number
  /** Optional 2D battle map state (procedural map config, AoE templates, map objects, fog of war). */
  battleMap?: BattleMapState
  /** Most recent per-combatant movement trail (for ghost arrows on the Battle Map). */
  lastMoves?: Record<string, MovementTrail>
  /** Compact ring buffer (up to 12) of recent combat moves/attacks/spells/effects. */
  recentEvents?: CombatEvent[]

  constructor(combatants: Combatant[]) {
    if (combatants.length === 0) {
      throw new Error("Encounter requires at least one combatant.")
    }
    const names = new Set<string>()
    for (const c of combatants) {
      if (names.has(c.name)) {
        throw new Error(`Duplicate combatant name "${c.name}" -- give each combatant a unique name (e.g. "${c.name} 1", "${c.name} 2").`)
      }
      names.add(c.name)
      if (c.maxHp <= 0) {
        throw new Error(`Combatant "${c.name}"'s maxHp must be positive, got ${c.maxHp}.`)
      }
      if (c.hp > c.maxHp) {
        throw new Error(`Combatant "${c.name}"'s hp (${c.hp}) can't exceed maxHp (${c.maxHp}).`)
      }
      if (c.hp < 0) {
        throw new Error(`Combatant "${c.name}"'s hp can't be negative, got ${c.hp}.`)
      }
      if (c.ac <= 0) {
        throw new Error(`Combatant "${c.name}"'s ac must be positive, got ${c.ac}.`)
      }
    }

    this.combatants = [...combatants].sort(
      (a, b) => b.initiative - a.initiative,
    )
    // Open on the first combatant who actually takes a turn (not a dead hero or downed monster).
    this.turnIndex = Math.max(0, this.combatants.findIndex(c => this.takesTurn(c)))
    this.round = 1
    this.version = 0
  }

  /** The combatant an absolute (unbounded, ever-incrementing) turn index maps to in the roster. */
  private combatantAt(turnIndex: number): Combatant {
    return this.combatants[turnIndex % this.combatants.length]
  }

  getCurrentTurn(): Combatant {
    return this.combatantAt(this.turnIndex)
  }

  /**
   * Whether a combatant gets a turn: anyone not dead (Exhaustion 6 kills at any hp) and above 0 hp, plus a persisted character at 0 hp who
   * isn't dead (they roll death saves on their turn). A monster/ad-hoc combatant at 0 hp is out.
   */
  private takesTurn(c: Combatant): boolean {
    return !c.isDead && (c.hp > 0 || c.isPersistedCharacter)
  }

  /**
   * Walks forward from `fromTurnIndex` to the next combatant that takes a turn (see takesTurn),
   * bounded to one full lap so an all-downed roster can't loop forever. Pure: never touches
   * `this.turnIndex`/`this.round`. Returns the new absolute turn index and how many round
   * rollovers the walk crossed (0 or 1). If nobody conscious is found within one lap it returns
   * wherever the scan ended -- the same fallthrough `nextTurn` has always had. Shared by
   * `nextTurn` (which applies the deltas) and `upcomingTurns` (which simulates it forward).
   */
  private scanForward(fromTurnIndex: number): { turnIndex: number; roundsAdvanced: number } {
    let turnIndex = fromTurnIndex
    let roundsAdvanced = 0
    for (let i = 0; i < this.combatants.length; i++) {
      turnIndex++
      if (turnIndex % this.combatants.length === 0) {
        roundsAdvanced++
      }
      if (this.takesTurn(this.combatantAt(turnIndex))) {
        return { turnIndex, roundsAdvanced }
      }
    }
    return { turnIndex, roundsAdvanced }
  }

  /**
   * Advances to the next turn, skipping any combatant that doesn't take a turn (see takesTurn) -- bounded to one full lap so an
   * all-downed encounter can't loop forever. `round` still increments correctly on every wrap
   * even while skipping. If nobody conscious is found within one lap, just returns wherever the
   * scan lands rather than throwing -- isCombatOver() is the signal to call end_encounter, not a
   * hard block here.
   */
  nextTurn(): Combatant {
    this.version++
    const { turnIndex, roundsAdvanced } = this.scanForward(this.turnIndex)
    this.turnIndex = turnIndex
    this.round += roundsAdvanced
    const current = this.getCurrentTurn()
    // A new turn: action, bonus action, attacks and (5e) the reaction all come back.
    delete current.turnState
    return current
  }

  /** Records which recharge actions a combatant is waiting on. */
  setRecharging(name: string, recharging: string[]): Combatant {
    const combatant = this.combatantNamed(name)
    combatant.recharging = recharging.length ? recharging : undefined
    this.version++
    return combatant
  }

  /** Records how many times a combatant has used each limited action this fight. */
  setUses(name: string, uses: Record<string, number>): Combatant {
    const combatant = this.combatantNamed(name)
    combatant.uses = uses
    this.version++
    return combatant
  }

  /** Records what a combatant has spent this turn. */
  setTurnState(name: string, turnState: TurnState): Combatant {
    const combatant = this.combatantNamed(name)
    combatant.turnState = turnState
    this.version++
    return combatant
  }

  /**
   * The next `count` turns after the current one, computed with the same skip-the-downed /
   * one-lap scan `nextTurn` uses -- without mutating encounter state. Each entry carries the
   * absolute round it falls in and whether it opens a new round. Returns `[]` when one or zero
   * combatants are conscious (a lone survivor has no meaningful "next" -- the scan would wrap a
   * full lap back to them and list them `count` times). With two or more conscious, always
   * returns exactly `count` entries, repeating a combatant when it acts again within the window.
   */
  upcomingTurns(count = 3): UpcomingTurn[] {
    if (this.combatants.filter(c => this.takesTurn(c)).length <= 1) {
      return []
    }
    const result: UpcomingTurn[] = []
    let turnIndex = this.turnIndex
    let round = this.round
    for (let i = 0; i < count; i++) {
      const scan = this.scanForward(turnIndex)
      turnIndex = scan.turnIndex
      round += scan.roundsAdvanced
      result.push({
        // Its turn hasn't started: what it spent last turn comes back then, so the preview doesn't show it.
        combatant: { ...this.combatantAt(turnIndex), turnState: undefined },
        round,
        startsNewRound: scan.roundsAdvanced > 0,
      })
    }
    return result
  }

  applyDamage(targetName: string, damage: number): Combatant {
    if (damage < 0) throw new Error(`Damage can't be negative, got ${damage}.`)
    const target = this.combatantNamed(targetName)
    target.hp = Math.max(0, target.hp - damage)
    this.version++
    return target
  }

  heal(targetName: string, amount: number): Combatant {
    if (amount < 0) throw new Error(`Healing can't be negative, got ${amount}.`)
    const target = this.combatantNamed(targetName)
    target.hp = Math.min(target.maxHp, target.hp + amount)

    this.version++
    return target
  }

  /**
   * Directly sets a combatant's hp, clamped at 0 (matching applyDamage's clamp). Unlike
   * applyDamage/heal, this doesn't compute the new value itself -- it's the sync point a caller
   * uses when hp was already correctly computed elsewhere (e.g. a persisted Character's
   * tempHP-aware takeDamage()), so the in-combat Combatant.hp doesn't drift from that value.
   */
  setHp(targetName: string, hp: number): Combatant {
    const target = this.combatantNamed(targetName)
    target.hp = Math.max(0, hp)

    this.version++
    return target
  }

  /**
   * Directly sets a combatant's conditions, overwriting the list entirely (no merge). Mirrors
   * setHp -- it's the sync point a caller uses when conditions were already correctly computed
   * elsewhere (a persisted Character's addCondition/removeCondition/tickConditions), so the
   * in-combat Combatant.conditions doesn't drift from that value.
   */
  setConditions(targetName: string, conditions: Condition[]): Combatant {
    const target = this.combatantNamed(targetName)
    target.conditions = conditions

    this.version++
    return target
  }

  /**
   * Directly sets a combatant's zone, overwriting any previous value. Mirrors setHp/setConditions
   * structurally -- unlike addCondition/removeCondition, this works for any combatant (persisted
   * or ad-hoc): zone has no Character-side field to drift from, so there's no second source of
   * truth to protect.
   */
  setZone(targetName: string, zone: Zone): Combatant {
    const target = this.combatantNamed(targetName)
    target.zone = zone

    this.version++
    return target
  }

  /**
   * Adds a condition to an ad-hoc/monster combatant's own tracked list (see `Combatant.conditions`
   * and `addConditionToList` for the stacking/dedupe rules). Throws for a persisted combatant --
   * their conditions are owned by the real Character (see `add_condition`), and editing
   * the Combatant copy directly here would drift from it the next time next_turn re-syncs.
   */
  addCondition(
    combatantName: string,
    name: string,
    options?: { level?: number; roundsRemaining?: number; kind?: "buff" | "debuff"; note?: string; acBonus?: number; sourceCaster?: string },
  ): Combatant {
    const combatant = this.findAdHocCombatant(combatantName)
    combatant.conditions = addConditionToList(combatant.conditions ?? [], name, options)
    this.version++
    return combatant
  }

  /**
   * Removes a condition from an ad-hoc/monster combatant's own tracked list (see
   * `removeConditionFromList` for the Exhaustion-level rule). Throws for a persisted combatant,
   * same reasoning as `addCondition`.
   */
  removeCondition(combatantName: string, name: string, options?: { levels?: number }): Combatant {
    const combatant = this.findAdHocCombatant(combatantName)
    combatant.conditions = removeConditionFromList(combatant.conditions ?? [], name, options)
    this.version++
    return combatant
  }

  /** Plain data for a snapshot file; fromJSON restores it exactly (turn, round, version, battleMap included). */
  toJSON(): EncounterSnapshot {
    return {
      combatants: this.combatants,
      turnIndex: this.turnIndex,
      round: this.round,
      version: this.version,
      ...(this.battleMap ? { battleMap: this.battleMap } : {}),
      ...(this.lastMoves && Object.keys(this.lastMoves).length > 0 ? { lastMoves: this.lastMoves } : {}),
      ...(this.recentEvents && this.recentEvents.length > 0 ? { recentEvents: this.recentEvents } : {}),
    }
  }

  /** Rebuilds a saved encounter, re-running the constructor's roster checks, then restoring its turn state. */
  static fromJSON(snapshot: EncounterSnapshot): Encounter {
    const encounter = new Encounter(snapshot.combatants)
    encounter.turnIndex = snapshot.turnIndex
    encounter.round = snapshot.round
    encounter.version = snapshot.version
    if (snapshot.battleMap) encounter.battleMap = snapshot.battleMap
    if (snapshot.lastMoves) encounter.lastMoves = snapshot.lastMoves
    if (snapshot.recentEvents) encounter.recentEvents = snapshot.recentEvents
    return encounter
  }

  /** Records a token move onto the combatant's current-round ghost trail (does not bump version separately). */
  recordMovement(name: string, from: GridPosition, to: GridPosition, ft: number): void {
    if (ft <= 0) return
    if (!this.lastMoves) this.lastMoves = {}
    const existing = this.lastMoves[name]
    const lastPt = existing?.points[existing.points.length - 1]
    if (existing && existing.round === this.round && lastPt && lastPt.x === from.x && lastPt.y === from.y) {
      existing.points = [...existing.points.slice(-9), { ...to }]
      existing.totalFt += ft
    } else {
      this.lastMoves[name] = { round: this.round, points: [{ ...from }, { ...to }], totalFt: ft }
    }
  }

  /** Appends a compact combat event to the Battle Map activity ring buffer (capped at 12; does not bump version separately). */
  recordEvent(event: Omit<CombatEvent, "round">): void {
    if (!this.recentEvents) this.recentEvents = []
    this.recentEvents.push({ round: this.round, ...event })
    if (this.recentEvents.length > 12) {
      this.recentEvents = this.recentEvents.slice(-12)
    }
  }

  /** Attach, replace, or clear the encounter's 2D battle map state. */
  setBattleMap(map: BattleMapState | undefined): void {
    this.battleMap = map
    this.version++
  }

  private assertBattleMap(): BattleMapState {
    if (!this.battleMap) {
      throw new Error("No battle map is active for this encounter. Call encounter_generate_map first.")
    }
    return this.battleMap
  }

  /** Place or move a combatant's token to grid cell `(x, y)`, clamped inside map bounds when a map is active. */
  setTokenPosition(name: string, x: number, y: number): Combatant {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`Invalid coordinates for "${name}": (${x}, ${y}).`)
    }
    const combatant = this.combatantNamed(name)
    let nx = Math.round(x)
    let ny = Math.round(y)
    if (this.battleMap) {
      const span = tokenOccupiedSpan(normalizeTokenSize(combatant.sizeCategory))
      nx = Math.max(0, Math.min(this.battleMap.config.widthCells - span, nx))
      ny = Math.max(0, Math.min(this.battleMap.config.heightCells - span, ny))
    } else {
      nx = Math.max(0, nx)
      ny = Math.max(0, ny)
    }
    combatant.position = { x: nx, y: ny }
    this.version++
    return combatant
  }

  /** Remove a combatant's token from the battle map. */
  clearTokenPosition(name: string): Combatant {
    const combatant = this.combatantNamed(name)
    delete combatant.position
    this.version++
    return combatant
  }

  /** Add or update an AoE template on the active battle map. */
  upsertAoe(aoe: AoeTemplate): AoeTemplate {
    const map = this.assertBattleMap()
    const idx = map.aoes.findIndex(a => a.id === aoe.id)
    if (idx >= 0) map.aoes[idx] = aoe
    else map.aoes.push(aoe)
    this.version++
    return aoe
  }

  /** Remove an AoE template by id. Returns true when removed. */
  removeAoe(id: string): boolean {
    const map = this.assertBattleMap()
    const before = map.aoes.length
    map.aoes = map.aoes.filter(a => a.id !== id)
    if (map.aoes.length === before) return false
    this.version++
    return true
  }

  /** Remove all AoE templates from the active battle map. */
  clearAoes(): void {
    const map = this.assertBattleMap()
    map.aoes = []
    this.version++
  }

  /** Add or update a tactical map object (door, pillar, terrain, fire, marker, etc.). */
  upsertMapObject(obj: MapObject): MapObject {
    const map = this.assertBattleMap()
    const idx = map.objects.findIndex(o => o.id === obj.id)
    if (idx >= 0) map.objects[idx] = obj
    else map.objects.push(obj)
    this.version++
    return obj
  }

  /** Remove a tactical map object by id. Returns true when removed. */
  removeMapObject(id: string): boolean {
    const map = this.assertBattleMap()
    const before = map.objects.length
    map.objects = map.objects.filter(o => o.id !== id)
    if (map.objects.length === before) return false
    this.version++
    return true
  }

  /** Toggle fog-of-war shading on or off. */
  setFogEnabled(enabled: boolean): void {
    const map = this.assertBattleMap()
    map.fog.enabled = enabled
    this.version++
  }

  /** Reveal a rectangular region of cells under fog of war (enabling fog if desired is left to caller). */
  revealFogRect(rect: FogRect): FogRect {
    const map = this.assertBattleMap()
    const x = Math.max(0, Math.min(map.config.widthCells - 1, Math.round(rect.x)))
    const y = Math.max(0, Math.min(map.config.heightCells - 1, Math.round(rect.y)))
    const clamped: FogRect = {
      id: rect.id,
      x,
      y,
      w: Math.max(1, Math.min(map.config.widthCells - x, Math.round(rect.w))),
      h: Math.max(1, Math.min(map.config.heightCells - y, Math.round(rect.h))),
    }
    const idx = map.fog.revealed.findIndex(r => r.id === clamped.id)
    if (idx >= 0) map.fog.revealed[idx] = clamped
    else map.fog.revealed.push(clamped)
    this.version++
    return clamped
  }

  /** Remove one revealed fog rectangle by id. */
  removeFogRect(id: string): boolean {
    const map = this.assertBattleMap()
    const before = map.fog.revealed.length
    map.fog.revealed = map.fog.revealed.filter(r => r.id !== id)
    if (map.fog.revealed.length === before) return false
    this.version++
    return true
  }

  /** Re-shroud the entire map (clears all revealed rectangles and explored LOS memory). */
  clearFogReveals(): void {
    const map = this.assertBattleMap()
    map.fog.revealed = []
    map.fog.explored = []
    this.version++
  }

  /** Records that a downed creature has been searched; refuses a second search, a saved character, or one still standing. */
  markLooted(name: string): Combatant {
    const combatant = this.combatantNamed(name)
    if (combatant.isPersistedCharacter) {
      throw new Error(`${combatant.name} is a saved character; trade with character_item instead.`)
    }
    if (combatant.hp > 0) {
      throw new Error(`${combatant.name} is still standing. Lifting something from a living creature is a Sleight of Hand check.`)
    }
    if (combatant.looted) throw new Error(`${combatant.name} has already been searched.`)
    combatant.looted = true
    this.version++
    return combatant
  }

  /** Finds a combatant by exact name, or throws with the closest name as a suggestion. */
  combatantNamed(name: string): Combatant {
    const combatant = this.combatants.find(c => c.name === name)
    if (!combatant) {
      const suggestion = fuzzyMatch(name, this.combatants.map(c => c.name))
      throw new Error(
        `Combatant "${name}" not found.` +
          (suggestion ? ` Did you mean "${suggestion}"?` : ` Combatants: ${this.combatants.map(c => c.name).join(", ")}.`),
      )
    }
    return combatant
  }

  private findAdHocCombatant(name: string): Combatant {
    const combatant = this.combatantNamed(name)
    if (combatant.isPersistedCharacter) {
      throw new Error(
        `"${name}" is a persisted character -- use add_condition/remove_condition instead, which next_turn/targetName already sync onto this combatant.`,
      )
    }
    return combatant
  }

  /** The "enemy" rule end_encounter shares: not party, and not on a party member's team (an ally). `isParty` defaults to every persisted character. */
  enemyFilter(isParty: (c: Combatant) => boolean = c => c.isPersistedCharacter): (c: Combatant) => boolean {
    const partyTeams = new Set(
      this.combatants.filter(c => isParty(c) && c.team !== undefined).map(c => c.team),
    )
    return c => !isParty(c) && !(c.team !== undefined && partyTeams.has(c.team))
  }

  /** XP of every downed enemy (see enemyFilter): allies and party members pay nothing. */
  totalXPEarned(isParty: (c: Combatant) => boolean = c => c.isPersistedCharacter): number {
    const isEnemy = this.enemyFilter(isParty)
    return this.combatants
      .filter(c => c.hp <= 0 && isEnemy(c))
      .reduce((total, c) => total + c.xp, 0)
  }

  /**
   * True once there's no meaningful conflict left. When teams are actually in use (2+ distinct
   * `team` values anywhere in the roster), that means one side wiped out: at most one distinct
   * team remains among conscious (hp > 0) combatants. When teams were never differentiated
   * (everyone shares one team value, including nobody setting one at all), team membership can't
   * signal anything, so this falls back to "at most one combatant left conscious" instead --
   * otherwise a fresh, teamless encounter with everyone still standing would trivially count as
   * "over" from the first turn, since they'd all share the same (undefined) team value. Purely
   * informational either way: never auto-ends the encounter.
   */
  isCombatOver(): boolean {
    const conscious = this.combatants.filter(c => c.hp > 0 && !c.isDead)
    const teamsInUse = new Set(this.combatants.map(c => c.team)).size > 1
    return teamsInUse
      ? new Set(conscious.map(c => c.team)).size <= 1
      : conscious.length <= 1
  }
}

export interface XPThresholds {
  easy: number
  medium: number
  hard: number
  deadly: number
}

/**
 * Standard D&D 5e (2014 DMG) "XP Thresholds by Character Level" table. Not sourced from any
 * cached SRD file -- this is Dungeon Master's Guide content, never released as open SRD/Basic
 * Rules text in either edition (checked both dnd5eapi.co and Open5e's srd-2024 rules). Hardcoded
 * from well-established, widely published reference values; unlike every other data table in
 * this codebase, it hasn't been independently verified against a cached source this session.
 */
export const XP_THRESHOLDS_BY_LEVEL: Record<number, XPThresholds> = {
  1: { easy: 25, medium: 50, hard: 75, deadly: 100 },
  2: { easy: 50, medium: 100, hard: 150, deadly: 200 },
  3: { easy: 75, medium: 150, hard: 225, deadly: 400 },
  4: { easy: 125, medium: 250, hard: 375, deadly: 500 },
  5: { easy: 250, medium: 500, hard: 750, deadly: 1100 },
  6: { easy: 300, medium: 600, hard: 900, deadly: 1400 },
  7: { easy: 350, medium: 750, hard: 1100, deadly: 1700 },
  8: { easy: 450, medium: 900, hard: 1400, deadly: 2100 },
  9: { easy: 550, medium: 1100, hard: 1600, deadly: 2400 },
  10: { easy: 600, medium: 1200, hard: 1900, deadly: 2800 },
  11: { easy: 800, medium: 1600, hard: 2400, deadly: 3600 },
  12: { easy: 1000, medium: 2000, hard: 3000, deadly: 4500 },
  13: { easy: 1100, medium: 2200, hard: 3400, deadly: 5100 },
  14: { easy: 1250, medium: 2500, hard: 3800, deadly: 5700 },
  15: { easy: 1400, medium: 2800, hard: 4300, deadly: 6400 },
  16: { easy: 1600, medium: 3200, hard: 4800, deadly: 7200 },
  17: { easy: 2000, medium: 3900, hard: 5900, deadly: 8800 },
  18: { easy: 2100, medium: 4200, hard: 6300, deadly: 9500 },
  19: { easy: 2400, medium: 4900, hard: 7300, deadly: 10900 },
  20: { easy: 2800, medium: 5700, hard: 8500, deadly: 12700 },
}

/**
 * The DMG's encounter multiplier: more simultaneous monsters means more actions per round than
 * their raw XP total suggests, so total monster XP gets scaled up before comparing it against
 * the party's thresholds. The whole tier shifts up one column for a small party (1-2) and down
 * one column for a large party (6+), per the DMG's own adjustment rule.
 */
export function encounterMultiplier(monsterCount: number, partySize: number): number {
  const tiers = [
    { max: 1, base: 1 },
    { max: 2, base: 1.5 },
    { max: 6, base: 2 },
    { max: 10, base: 2.5 },
    { max: 14, base: 3 },
    { max: Infinity, base: 4 },
  ]
  const shiftedTiers =
    partySize <= 2
      ? [1.5, 2, 2.5, 3, 4, 5]
      : partySize >= 6
        ? [0.5, 1, 1.5, 2, 2.5, 3]
        : tiers.map(t => t.base)

  const index = tiers.findIndex(t => monsterCount <= t.max)
  return shiftedTiers[index === -1 ? shiftedTiers.length - 1 : index]
}

export type EncounterDifficulty = "trivial" | "easy" | "medium" | "hard" | "deadly"

export interface EncounterDifficultyResult {
  totalMonsterXP: number
  adjustedXP: number
  partyThresholds: XPThresholds
  difficulty: EncounterDifficulty
}

/** Sums the party's per-level thresholds and compares the monsters' multiplier-adjusted XP against them. */
export function suggestEncounterDifficulty(
  partyLevels: number[],
  monsterXPs: number[],
): EncounterDifficultyResult {
  const partyThresholds = partyLevels.reduce<XPThresholds>(
    (totals, level) => {
      const t = XP_THRESHOLDS_BY_LEVEL[level]
      if (!t) {
        throw new Error(`No XP threshold for party level ${level} (valid range: 1-20)`)
      }
      return {
        easy: totals.easy + t.easy,
        medium: totals.medium + t.medium,
        hard: totals.hard + t.hard,
        deadly: totals.deadly + t.deadly,
      }
    },
    { easy: 0, medium: 0, hard: 0, deadly: 0 },
  )

  const totalMonsterXP = monsterXPs.reduce((sum, xp) => sum + xp, 0)
  const adjustedXP = totalMonsterXP * encounterMultiplier(monsterXPs.length, partyLevels.length)

  let difficulty: EncounterDifficulty = "trivial"
  if (adjustedXP >= partyThresholds.deadly) difficulty = "deadly"
  else if (adjustedXP >= partyThresholds.hard) difficulty = "hard"
  else if (adjustedXP >= partyThresholds.medium) difficulty = "medium"
  else if (adjustedXP >= partyThresholds.easy) difficulty = "easy"

  return { totalMonsterXP, adjustedXP, partyThresholds, difficulty }
}
