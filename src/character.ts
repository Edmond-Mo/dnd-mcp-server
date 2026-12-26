/** A stateful player character built on dice.ts's pure mechanics. No MCP/transport imports. */

import {
  roll4d6DropLowest,
  makeImmune,
  rollCheck,
  rollDamage,
  rollDie,
  type AbilityScoreRollResult,
  type CheckResult,
  type D20RollResult,
  type DamageRollResult,
} from "./dice.js"
import type { MagicItemRuleset } from "./loot.js"

/** The six 5e ability score keys. */
export type Ability = "str" | "dex" | "con" | "int" | "wis" | "cha"

export interface AbilityScores {
  str: number
  dex: number
  con: number
  int: number
  wis: number
  cha: number
}

/**
 * An active condition on a Character. `level` is only meaningful for "Exhaustion" (1-6, the 2024
 * PHB's cumulative model). `roundsRemaining` is an optional duration, decremented by
 * `tickConditions()`; omitted means indefinite (until explicitly removed).
 */
export interface Condition {
  name: string
  level?: number
  roundsRemaining?: number
  /** Optional classification ("buff" vs "debuff") for combat UI display; SRD conditions default automatically when omitted. */
  kind?: "buff" | "debuff"
  /** Optional short mechanical reminder shown in Battle Map tooltips (e.g. "+1d4 to attacks & saves", "+2 AC"). */
  note?: string
  /** Optional temporary AC modifier applied by this active condition/buff (e.g. Shield of Faith +2, Shield +5, Slowed -2). */
  acBonus?: number
  /** Optional name of the caster sustaining this effect via concentration (auto-removed when their concentration ends). */
  sourceCaster?: string
}

/**
 * Adds a condition or combat effect (buff/debuff) to a condition list, per 5e's rules. "Exhaustion"
 * stacks: re-adding it increases the existing level by `options.level` (default 1), capped at 6,
 * rather than duplicating. Any other condition dedupes by name (case-insensitively); re-adding one
 * refreshes `roundsRemaining`, `kind`, `note`, or `acBonus` when passed, otherwise no-ops. Pure and
 * Character-independent so it can also back an ad-hoc/monster `Combatant`'s conditions
 * (`Encounter.addCondition`, encounter.ts) -- `Character` delegates to this for its own `addCondition`.
 */
export function addConditionToList(
  conditions: Condition[],
  name: string,
  options?: { level?: number; roundsRemaining?: number; kind?: "buff" | "debuff"; note?: string; acBonus?: number; sourceCaster?: string },
): Condition[] {
  if ((options?.level ?? 1) < 1) throw new Error(`Condition level must be at least 1, got ${options?.level}.`)
  if ((options?.roundsRemaining ?? 1) < 1) throw new Error(`roundsRemaining must be at least 1, got ${options?.roundsRemaining}.`)
  const nameLower = name.trim().toLowerCase()
  const existing = conditions.find(c => c.name.toLowerCase() === nameLower)
  if (name === "Exhaustion") {
    const increase = options?.level ?? 1
    return existing
      ? conditions.map(c =>
          c.name === "Exhaustion" ? { ...c, level: Math.min((c.level ?? 0) + increase, 6) } : c,
        )
      : [...conditions, { name, level: Math.min(increase, 6) }]
  }
  const extra: Partial<Condition> = {
    ...(options?.roundsRemaining !== undefined ? { roundsRemaining: options.roundsRemaining } : {}),
    ...(options?.kind !== undefined ? { kind: options.kind } : {}),
    ...(options?.note?.trim() ? { note: options.note.trim() } : {}),
    ...(options?.acBonus !== undefined && options.acBonus !== 0 ? { acBonus: options.acBonus } : {}),
    ...(options?.sourceCaster?.trim() ? { sourceCaster: options.sourceCaster.trim() } : {}),
  }
  if (existing) {
    return Object.keys(extra).length > 0
      ? conditions.map(c => (c.name.toLowerCase() === nameLower ? { ...c, ...extra } : c))
      : conditions
  }
  return [...conditions, { name, ...extra }]
}

/**
 * Removes a condition from a condition list. "Exhaustion" with `options.levels` set reduces the
 * level by that amount instead, dropping the condition entirely once it falls below 1 (per 5e's
 * rule). A no-op if the condition isn't present. Pure and Character-independent, same reasoning
 * as `addConditionToList` -- `Character` delegates to this for its own `removeCondition`.
 */
export function removeConditionFromList(
  conditions: Condition[],
  name: string,
  options?: { levels?: number },
): Condition[] {
  if ((options?.levels ?? 1) < 1) throw new Error(`levels must be at least 1, got ${options?.levels}.`)
  if (name === "Exhaustion" && options?.levels !== undefined) {
    const existing = conditions.find(c => c.name === "Exhaustion")
    if (!existing) return conditions
    const newLevel = (existing.level ?? 0) - options.levels
    return newLevel < 1
      ? conditions.filter(c => c.name !== "Exhaustion")
      : conditions.map(c => (c.name === "Exhaustion" ? { ...c, level: newLevel } : c))
  }
  const nameLower = name.trim().toLowerCase()
  return conditions.filter(c => c.name.toLowerCase() !== nameLower)
}

/**
 * Advances a list of conditions by one round: decrements `roundsRemaining` for each condition
 * that has one, dropping any that reach 0 (an indefinite condition, or Exhaustion's `level`, is
 * left untouched). Pure and Character-independent so it can also tick an ad-hoc/monster
 * `Combatant`'s conditions in `next_turn` (index.ts), which has no backing `Character` to call
 * `Character.tickConditions()` on -- that method delegates to this for the conditions half of its
 * work (tempHP's own expiry tick stays Character-only, since ad-hoc combatants have no tempHP).
 */
export function tickConditionsList(conditions: Condition[]): Condition[] {
  return conditions
    .map(c =>
      c.roundsRemaining !== undefined ? { ...c, roundsRemaining: c.roundsRemaining - 1 } : c,
    )
    .filter(c => c.roundsRemaining === undefined || c.roundsRemaining > 0)
}

/** Per-condition self-side effects on ability checks/attacks/saves, keyed by condition name. */
/** 2024 Exhaustion penalty to every d20 test (2 per level), for any combatant's condition list. */
export function exhaustionPenalty(conditions: Condition[]): number {
  return 2 * (conditions.find(c => c.name === "Exhaustion")?.level ?? 0)
}

interface ConditionEffect {
  disadvantageOnAbilityChecks?: boolean
  disadvantageOnAttacks?: boolean
  advantageOnAttacks?: boolean
  disadvantageOnDexSaves?: boolean
  autoFailStrDexSaves?: boolean
  /** Auto-fails an ability check made with `requiresSight: true` (Blinded's unconditional SRD text). */
  autoFailSightChecks?: boolean
  /** Auto-fails an ability check made with `requiresHearing: true` (Deafened's unconditional SRD text). */
  autoFailHearingChecks?: boolean
  incapacitated?: boolean
}

/**
 * Built from `srd/conditions/*.json`'s cached 2014 SRD text (the mechanical text -- advantage/
 * disadvantage roles, auto-fail saves -- is materially unchanged from the 2024 rules). Frightened
 * is deliberately absent: its only effects are conditioned on the fear source being within line of
 * sight, which this class can't evaluate, so it stays tracked-only. Charmed is likewise tracked-only
 * (see `add_condition`'s description) -- its charmer-identity restriction needs a
 * relationship model `Character` doesn't have. Deafened's own effect (auto-fail a hearing-based
 * check) IS mechanized below, unlike Charmed/Frightened.
 */
const CONDITION_EFFECTS: Record<string, ConditionEffect> = {
  Poisoned: { disadvantageOnAbilityChecks: true, disadvantageOnAttacks: true },
  Restrained: { disadvantageOnAttacks: true, disadvantageOnDexSaves: true },
  Prone: { disadvantageOnAttacks: true },
  Blinded: { disadvantageOnAttacks: true, autoFailSightChecks: true },
  Deafened: { autoFailHearingChecks: true },
  Invisible: { advantageOnAttacks: true },
  Incapacitated: { incapacitated: true },
  Paralyzed: { autoFailStrDexSaves: true, incapacitated: true },
  Petrified: { autoFailStrDexSaves: true, incapacitated: true },
  Stunned: { autoFailStrDexSaves: true, incapacitated: true },
  Unconscious: { autoFailStrDexSaves: true, incapacitated: true },
}

/** Per-condition effects on an attacker targeting a creature with this condition. */
interface TargetConditionEffect {
  attackerAdvantage?: boolean
  attackerDisadvantage?: boolean
  /** Only Paralyzed/Unconscious carry this per the cached SRD text -- Petrified/Stunned grant advantage only. */
  autoCritWithinFiveFeet?: boolean
}

/** Prone isn't listed here -- its advantage/disadvantage depends on range, handled directly in attack(). */
const TARGET_CONDITION_EFFECTS: Record<string, TargetConditionEffect> = {
  Blinded: { attackerAdvantage: true },
  Restrained: { attackerAdvantage: true },
  Petrified: { attackerAdvantage: true },
  Stunned: { attackerAdvantage: true },
  Paralyzed: { attackerAdvantage: true, autoCritWithinFiveFeet: true },
  Unconscious: { attackerAdvantage: true, autoCritWithinFiveFeet: true },
  Invisible: { attackerDisadvantage: true },
}

/**
 * A named limited-use resource pool (Rage, Ki, Sorcery Points, Superiority Dice, Channel
 * Divinity, Second Wind, Action Surge, ...). Generic and SRD-agnostic -- `Character` doesn't
 * know what any given resource means, just how many uses remain and when it recharges.
 */
export interface Resource {
  name: string
  current: number
  max: number
  recharge: "shortRest" | "longRest" | "both"
}

/**
 * Optional expiry on a `tempHP` grant -- either a per-round countdown ticked by
 * `tickConditions()`, or a rest boundary cleared by `shortRest()`/`longRest()`. Only ever holds
 * `"shortRest"` or `"longRest"` for the rest variant (not `Resource.recharge`'s `"both"` -- a
 * grant expires on exactly the boundary its source named, not on either rest).
 */
export type TempHPExpiry =
  | { type: "rounds"; roundsRemaining: number }
  | { type: "rest"; recharge: "shortRest" | "longRest" }

/**
 * A named item on a character's inventory. `slot` drives equip-time conflict checking:
 * "armor"/"shield" cap at 1 equipped simultaneously, "weapon" caps at 2 (two hands);
 * "accessory" and an omitted slot are uncapped. The four bonus fields only apply while
 * `equipped` is true, and are caller-supplied (not parsed from SRD item text -- magic item
 * effects are too varied/narrative to reliably reduce to numbers automatically).
 */
export interface InventoryItem {
  name: string
  equipped: boolean
  /** How many are carried (torches, flasks of oil); undefined means one. */
  quantity?: number
  slot?: "armor" | "shield" | "weapon" | "accessory"
  /** Optional explicit weapon placement: "main" (Main Hand), "off" (Off-Hand), or "ranged" (Ranged slot). */
  hand?: "main" | "off" | "ranged"
  acBonus?: number
  attackBonus?: number
  damageBonus?: number
  savingThrowBonus?: number
  /** Flat bonus to all ability checks while equipped, e.g. a Stone of Good Luck's +1. Distinct from savingThrowBonus -- a Stone of Good Luck carries both, a Ring of Protection only the save bonus. */
  abilityCheckBonus?: number
  /**
   * Which SRD magic-items cache this item's name resolves against (e.g. as rolled by
   * generate_loot) -- tells a later srd_lookup call which ruleset to pass.
   * Undefined for items that never went through that path (unknown, not a "2014" default).
   */
  ruleset?: MagicItemRuleset
  /**
   * Set whenever this item transitions to equipped (see Character's private equipCounter) --
   * drives slot-eviction order in makeRoomInSlot. Undefined for a never-equipped item; old saved
   * data without this field defaults to 0, which just means those items can't be distinguished
   * in age from each other (but are never mistaken for newer than a freshly-equipped item).
   */
  equippedAt?: number
  /** The weapon a magic weapon is built on, for "any sword" items (e.g. a Flame Tongue on a "Longsword"); read by weaponAttack. */
  baseWeapon?: string
  /** The armor an "any armor" magic item is built on (e.g. "Plate Armor" for Armor of Resistance); refreshArmorClass reads it through wornArmor. */
  baseArmor?: string
  /** "Your Constitution score is 19 while you wear this": sets a score while equipped, never lowers it (see effectiveAbilityScores). */
  abilityScores?: Partial<AbilityScores>
  /** Damage types (e.g. "fire") resisted while equipped: takeDamage halves them. */
  resistances?: string[]
}

/**
 * A permanent bonus source with no equip/slot concept -- active from the moment it's added until
 * removed. For species traits, class features, feats, and background benefits: the mechanical
 * counterpart to InventoryItem, for bonuses that aren't tied to a piece of gear. Caller-supplied
 * for the same reason InventoryItem's bonuses are -- SRD trait/feat text is free-form prose with
 * no structured numeric data to parse, and most real effects (Rage, Sneak Attack, Fire's Burn)
 * are conditional or resource-gated rather than a flat always-on number; this only fits a
 * genuinely unconditional bonus (e.g. the Defense fighting style's flat +1 AC).
 */
export interface Trait {
  name: string
  /** Where this came from -- provenance/display only, not read by any mechanic. */
  source?: "species" | "class" | "subclass" | "background" | "feat"
  acBonus?: number
  attackBonus?: number
  damageBonus?: number
  savingThrowBonus?: number
  /** Flat bonus to all ability checks, e.g. a species/feat trait that grants one unconditionally. */
  abilityCheckBonus?: number
  /** Sets a score for as long as the trait lasts, never lowers it; see InventoryItem.abilityScores. */
  abilityScores?: Partial<AbilityScores>
  /** Damage types always resisted, e.g. a Tiefling's fire. */
  resistances?: string[]
  /** Limits attackBonus/damageBonus to weapon attacks of one kind (Archery: "ranged weapon"); spell attacks never get it. */
  appliesTo?: WeaponKind
}

export type WeaponKind = "melee weapon" | "ranged weapon"

/**
 * Descriptive-only companion voice profile (never mechanically read, like race/background) --
 * lets the DM dispatch a subagent to voice this character distinctly rather than generically.
 * A companion Character carries one; the human player's own Character simply omits it.
 */
/** The nine classic D&D alignments derived from the 2-axis Law/Chaos × Good/Evil tracker. */
export const ALIGNMENT_PRESETS = [
  "Lawful Good",
  "Neutral Good",
  "Chaotic Good",
  "Lawful Neutral",
  "True Neutral",
  "Chaotic Neutral",
  "Lawful Evil",
  "Neutral Evil",
  "Chaotic Evil",
] as const
export type AlignmentPreset = (typeof ALIGNMENT_PRESETS)[number]

/** Threshold (out of ±100) separating Lawful/Chaotic and Good/Evil bands from Neutral. */
export const ALIGNMENT_BAND_THRESHOLD = 34
const MAX_ALIGNMENT_HISTORY = 10

export interface AlignmentShift {
  lawDelta: number
  goodDelta: number
  reason: string
  /** Optional in-game Harptos timestamp or session stamp. */
  at?: string
}

/**
 * Dynamic 2-axis alignment tracker (-100..+100 on each axis):
 * - `lawChaos`: +100 = Pure Law, 0 = Neutral, -100 = Pure Chaos
 * - `goodEvil`: +100 = Pure Good, 0 = Neutral, -100 = Pure Evil
 */
export interface CharacterAlignment {
  lawChaos: number
  goodEvil: number
  history?: AlignmentShift[]
}

export interface AlignmentSummary {
  label: AlignmentPreset
  lawChaos: number
  goodEvil: number
  lawLabel: "Lawful" | "Neutral" | "Chaotic"
  moralLabel: "Good" | "Neutral" | "Evil"
  history: AlignmentShift[]
}

export function clampAlignmentAxis(value: number): number {
  if (!Number.isFinite(value)) throw new Error(`Alignment axis must be a finite number, got ${value}.`)
  return Math.max(-100, Math.min(100, Math.round(value)))
}

/** Maps a classic 9-alignment preset to balanced starting coordinates (±55 / 0) with room to drift. */
export function alignmentFromPreset(preset: AlignmentPreset): { lawChaos: number; goodEvil: number } {
  const lawChaos = preset.startsWith("Lawful") ? 55 : preset.startsWith("Chaotic") ? -55 : 0
  const goodEvil = preset.endsWith("Good") ? 55 : preset.endsWith("Evil") ? -55 : 0
  return { lawChaos, goodEvil }
}

/** Derives the classic 9-alignment label from 2-axis coordinates. */
export function alignmentLabel(alignment: Pick<CharacterAlignment, "lawChaos" | "goodEvil">): AlignmentPreset {
  const law = alignment.lawChaos >= ALIGNMENT_BAND_THRESHOLD ? "Lawful" : alignment.lawChaos <= -ALIGNMENT_BAND_THRESHOLD ? "Chaotic" : "Neutral"
  const moral = alignment.goodEvil >= ALIGNMENT_BAND_THRESHOLD ? "Good" : alignment.goodEvil <= -ALIGNMENT_BAND_THRESHOLD ? "Evil" : "Neutral"
  if (law === "Neutral" && moral === "Neutral") return "True Neutral"
  return `${law} ${moral}` as AlignmentPreset
}

export function alignmentSummary(alignment: CharacterAlignment): AlignmentSummary {
  const lawChaos = clampAlignmentAxis(alignment.lawChaos)
  const goodEvil = clampAlignmentAxis(alignment.goodEvil)
  const lawLabel = lawChaos >= ALIGNMENT_BAND_THRESHOLD ? "Lawful" : lawChaos <= -ALIGNMENT_BAND_THRESHOLD ? "Chaotic" : "Neutral"
  const moralLabel = goodEvil >= ALIGNMENT_BAND_THRESHOLD ? "Good" : goodEvil <= -ALIGNMENT_BAND_THRESHOLD ? "Evil" : "Neutral"
  return {
    label: alignmentLabel({ lawChaos, goodEvil }),
    lawChaos,
    goodEvil,
    lawLabel,
    moralLabel,
    history: alignment.history ? alignment.history.slice(-MAX_ALIGNMENT_HISTORY) : [],
  }
}

/** One directional relationship stance owned privately by a companion toward another person. */
export interface CompanionBond {
  /** Short stance label, e.g. "hate", "resentful", "wary", "indifferent", "respectful", "warm", "fond", "loyal", "infatuated", "in love". */
  stance: string
  /** Optional short private reason or nuance behind this stance. */
  note?: string
}

export interface CharacterPersona {
  /** How they talk -- cadence, vocabulary, verbal tics. */
  voice: string
  /** Habits, mannerisms, running jokes -- what makes them recognizable in a scene. */
  quirks?: string
  /** What they want, personally, independent of the party's current quest. */
  motivation?: string
  /** Their read on / relationship to the human player's character. */
  bondToPlayer?: string
  /**
   * Private directional feelings toward specific people (PC, fellow companions, recurring NPCs),
   * keyed by person name. Asymmetric by design, kept hidden from the player-facing Party Sheet
   * and isolated exclusively to this companion's own subagent.
   */
  bonds?: Record<string, CompanionBond>
  /**
   * Private first-person subjective memory (what this companion personally witnessed, suspects,
   * trusts, or fears — including mistaken theories). Saved at checkpoints and fed ONLY back to
   * this companion's isolated subagent so they never inherit DM omniscience or secrets.
   */
  journal?: string
}

/**
 * A spell the sheet records: a class spell known or prepared, or one a species, feat or subclass
 * grants. cast_spell reads `ability` (else the class's) and spends `freeCastResource(name)` on a free cast.
 */
export interface SheetSpell {
  name: string
  /** Casting ability for this spell; omitted means the class's. */
  ability?: Ability
  source?: Trait["source"]
  /** True when the spell has free casts, paid from the resource freeCastResource(name). */
  free?: boolean
}

/** The resource a spell's free casts come from (e.g. Hellish Rebuke once per long rest). */
export const freeCastResource = (spell: string) => `Free cast: ${spell}`

const SLOT_CAPS: Record<string, number> = { armor: 1, shield: 1, weapon: 2 }

/** A bare legacy condition string (pre-`Condition[]` saved data) normalizes to a nameless-effect entry; a bare "Exhaustion" string gets level 1 so its stacking arithmetic has a number to work with. */
function normalizeCondition(raw: string | Condition): Condition {
  if (typeof raw === "string") {
    return raw === "Exhaustion" ? { name: raw, level: 1 } : { name: raw }
  }
  return raw
}

function activeConditionEffects(conditions: Condition[]): ConditionEffect[] {
  return conditions
    .map(c => CONDITION_EFFECTS[c.name])
    .filter((e): e is ConditionEffect => e !== undefined)
}

/** What a creature's own conditions do to its saving throw with `ability`: auto-fail (Paralyzed etc. on Str/Dex) or disadvantage (Restrained on Dex). */
export function saveConditionEffects(conditions: Condition[], ability: Ability): { autoFail: boolean; disadvantage: boolean } {
  const effects = activeConditionEffects(conditions)
  return {
    autoFail: (ability === "str" || ability === "dex") && effects.some(e => e.autoFailStrDexSaves),
    disadvantage: ability === "dex" && effects.some(e => e.disadvantageOnDexSaves),
  }
}

/** Standard 5e ability modifier: floor((score - 10) / 2). */
export function abilityModifier(score: number): number {
  return Math.floor((score - 10) / 2)
}

/** Standard 5e proficiency bonus by level: +2 at 1-4, +3 at 5-8, ... +6 at 17-20. */
export function proficiencyBonusForLevel(level: number): number {
  return Math.floor((level - 1) / 4) + 2
}

/** Cumulative XP required to reach a given level (1-20), per the 5e Basic Rules/SRD table. */
const XP_THRESHOLDS: Record<number, number> = {
  1: 0,
  2: 300,
  3: 900,
  4: 2700,
  5: 6500,
  6: 14000,
  7: 23000,
  8: 34000,
  9: 48000,
  10: 64000,
  11: 85000,
  12: 100000,
  13: 120000,
  14: 140000,
  15: 165000,
  16: 195000,
  17: 225000,
  18: 265000,
  19: 305000,
  20: 355000,
}

export function xpThresholdForLevel(level: number): number {
  const threshold = XP_THRESHOLDS[level]
  if (threshold === undefined) {
    throw new Error(`No XP threshold for level ${level} (valid range: 1-20)`)
  }
  return threshold
}

export interface CharacterOptions {
  name: string
  abilityScores: AbilityScores
  maxHP: number
  /** Defaults to maxHP when omitted (a freshly created character starts at full health). */
  hp?: number
  ac: number
  /** Defaults to 2 (the 5e level-1 default) when omitted. */
  proficiencyBonus?: number
  /** Defaults to 0. Only meaningful when restoring an unconscious character from saved data. */
  deathSaveSuccesses?: number
  /** Defaults to 0. Only meaningful when restoring an unconscious character from saved data. */
  deathSaveFailures?: number
  /** Defaults to 0. Only meaningful when restoring a character from saved data. */
  xp?: number
  /**
   * The remaining fields are descriptive only -- set by characterBuilder.ts's SRD-driven
   * creation path, but never read by any mechanic here (rollAbilityCheck/attack still take
   * an explicit `proficient` flag per call). They exist so a character sheet can display
   * what a caller resolved from SRD choice data.
   */
  race?: string
  characterClass?: string
  subclass?: string
  background?: string
  /** The feat granted by the chosen background (e.g. Acolyte -> "Magic Initiate"), if any. */
  backgroundFeat?: string
  /** Defaults to 1. */
  level?: number
  speed?: number
  proficiencies?: string[]
  /** Skills (each also in `proficiencies`) that add the proficiency bonus twice. Read by rollAbilityCheck's caller. */
  expertise?: string[]
  savingThrowProficiencies?: Ability[]
  /** Unlike the other SRD-derived fields above, this one IS mechanically read: equipped items'
   * bonus fields feed effectiveAC()/equipmentAttackBonus()/equipmentDamageBonus()/
   * equipmentSavingThrowBonus()/equipmentAbilityCheckBonus(), which attack()/rollAbilityCheck()
   * consult directly. Defaults to []. */
  inventory?: InventoryItem[]
  /** Also mechanically read, alongside inventory -- see Trait's own comment. Defaults to []. */
  traits?: Trait[]
  /** Spells recorded on the sheet (see SheetSpell). Defaults to []. */
  spells?: SheetSpell[]
  /** Weapons (base names, e.g. "Longsword") whose 2024 Weapon Mastery the character can use. Defaults to []. */
  weaponMasteries?: string[]
  /** Active conditions (e.g. "Prone", "Poisoned", a leveled "Exhaustion") -- mechanically enforced by rollAbilityCheck/attack/takeDamage/heal. Defaults to []. */
  conditions?: Condition[]
  /** Feats gained via level-up (e.g. repeated "Ability Score Improvement" picks, "Alert", a Boon at 19). Defaults to []. */
  feats?: string[]
  /** Absorbs damage before hp; doesn't stack additively (a new grant takes the higher value). Defaults to 0. */
  tempHP?: number
  /** Display/provenance label for the current `tempHP` grant (e.g. "Shield of Faith") -- not mechanically read elsewhere. Undefined for a plain grant or when `tempHP` is 0. */
  tempHPSource?: string
  /** Optional expiry on the current `tempHP` grant -- see `TempHPExpiry`. Undefined means indefinite (until spent or overwritten by a higher grant). */
  tempHPExpiry?: TempHPExpiry
  /** Hit dice available to spend on a short rest. Defaults to the current level (one hit die per level; no multiclassing support). */
  hitDiceRemaining?: number
  /** Named limited-use resource pools (Rage, Ki, Sorcery Points, ...). Defaults to []. */
  resources?: Resource[]
  /** Heroic Inspiration (2024 rules: a reroll, not advantage -- see useInspiration()). Defaults to false. */
  hasInspiration?: boolean
  /**
   * Flat gp float -- no cp/sp/ep/pp denomination tracking, consistent with this codebase not
   * modeling weight/encumbrance either. Defaults to 0.
   */
  gold?: number
  /** Companion voice profile -- see CharacterPersona. Undefined for the human player's own Character (see isPlayerCharacter). */
  persona?: CharacterPersona
  /** Dynamic 2-axis alignment track (-100..+100 on Law/Chaos and Good/Evil). */
  alignment?: CharacterAlignment
  /**
   * True for the human player's own Character, false for a companion/NPC-turned-Character.
   * Purely descriptive, like `persona` -- never read by any mechanic, and not enforced to be
   * true on exactly one saved character (a multi-human-player table is a legitimate future case
   * this doesn't block). Defaults to false.
   */
  isPlayerCharacter?: boolean
  /** The concentration spell this character is holding, if any (cast_spell sets it; damage may end it). */
  concentration?: string
}

/** roll, not a CheckResult -- attack() applies its own hit logic on top of the raw d20 roll (see attack()'s comment). */
export interface AttackResult {
  roll: D20RollResult
  targetAC: number
  hit: boolean
  /** null on a miss -- damage is only rolled when the attack actually hits. */
  damage: DamageRollResult | null
}

/**
 * One attack roll against a target, shared by Character.attack and a monster's attack in
 * encounterService: the attacker's own conditions (incapacitated, advantage/disadvantage,
 * Exhaustion's -2 per level), the target's conditions (advantage/disadvantage, Prone by range,
 * auto-crit within 5 ft), d20 vs AC, and the damage roll on a hit. `modifier` is the attack bonus
 * before any Exhaustion penalty.
 */
export function resolveAttack(options: {
  attackerName: string
  attackerConditions: Condition[]
  modifier: number
  targetAC: number
  damageNotation: string
  damageBonus?: number
  advantage?: boolean
  disadvantage?: boolean
  vulnerable?: boolean
  resistant?: boolean
  immune?: boolean
  targetConditions?: Condition[]
  withinFiveFeet?: boolean
  critOn?: number
}): AttackResult {
  const {
    attackerName,
    attackerConditions,
    targetAC,
    damageNotation,
    damageBonus = 0,
    advantage,
    disadvantage,
    vulnerable,
    resistant,
    immune,
    targetConditions,
    withinFiveFeet = false,
    critOn,
  } = options
  const selfEffects = activeConditionEffects(attackerConditions)
  if (selfEffects.some(e => e.incapacitated)) {
    throw new Error(`${attackerName} is incapacitated and cannot attack.`)
  }
  const selfAdvantage = selfEffects.some(e => e.advantageOnAttacks)
  const selfDisadvantage = selfEffects.some(e => e.disadvantageOnAttacks)

  let targetAdvantage = false
  let targetDisadvantage = false
  let autoCrit = false
  for (const condition of targetConditions ?? []) {
    if (condition.name === "Prone") {
      if (withinFiveFeet) {
        targetAdvantage = true
      } else {
        targetDisadvantage = true
      }
      continue
    }
    const effect = TARGET_CONDITION_EFFECTS[condition.name]
    if (!effect) continue
    if (effect.attackerAdvantage) targetAdvantage = true
    if (effect.attackerDisadvantage) targetDisadvantage = true
    if (effect.autoCritWithinFiveFeet) autoCrit = true
  }

  const check = rollCheck(targetAC, {
    modifier: options.modifier - exhaustionPenalty(attackerConditions),
    advantage: advantage || selfAdvantage || targetAdvantage,
    disadvantage: disadvantage || selfDisadvantage || targetDisadvantage,
    critOn,
  })
  const hit = check.roll.isCriticalHit || (check.success && !check.roll.isCriticalMiss)
  const isCrit = check.roll.isCriticalHit || (hit && autoCrit && withinFiveFeet)
  const damage = hit ? rollDamage(damageNotation, isCrit, vulnerable, resistant, damageBonus) : null
  if (damage && immune) makeImmune(damage)

  return { roll: check.roll, targetAC, hit, damage }
}

/** Case-insensitive membership in a freeform skill list (proficiencies or expertise). */
export function hasSkill(list: string[] | undefined, skill: string): boolean {
  const target = skill.trim().toLowerCase()
  return (list ?? []).some(entry => entry.trim().toLowerCase() === target)
}

/** Expertise needs proficiency in the same skill: throws naming any skill that lacks it. */
export function validateExpertise(proficiencies: string[] | undefined, expertise: string[]): void {
  const missing = expertise.filter(skill => !hasSkill(proficiencies, skill))
  if (missing.length > 0) {
    throw new Error(`Expertise needs proficiency first; not proficient in: ${missing.join(", ")}`)
  }
}

/** Rounds to the copper (0.01gp) so repeated half-price sales don't accumulate float drift like 12.149999999. */
function roundGold(gp: number): number {
  return Math.round(gp * 100) / 100
}

/** The flat bonus fields items and traits can carry. */
export const BONUS_FIELDS = ["acBonus", "attackBonus", "damageBonus", "savingThrowBonus", "abilityCheckBonus"] as const
/** Trait bonuses: up to +2 (Archery, Dueling), down to -5 for a curse. */
export const TRAIT_BONUS_MIN = -5
export const TRAIT_BONUS_MAX = 2

export class Character {
  name: string
  abilityScores: AbilityScores
  maxHP: number
  hp: number
  ac: number
  proficiencyBonus: number
  deathSaveSuccesses: number
  deathSaveFailures: number
  xp: number
  race?: string
  characterClass?: string
  subclass?: string
  background?: string
  backgroundFeat?: string
  level?: number
  speed?: number
  proficiencies?: string[]
  /** Skills (each also in `proficiencies`) that add the proficiency bonus twice. Read by rollAbilityCheck's caller. */
  expertise?: string[]
  savingThrowProficiencies?: Ability[]
  inventory: InventoryItem[]
  traits: Trait[]
  spells: SheetSpell[]
  weaponMasteries: string[]
  conditions: Condition[]
  feats: string[]
  tempHP: number
  tempHPSource?: string
  tempHPExpiry?: TempHPExpiry
  hitDiceRemaining: number
  resources: Resource[]
  hasInspiration: boolean
  gold: number
  persona?: CharacterPersona
  alignment?: CharacterAlignment
  isPlayerCharacter: boolean
  concentration?: string
  /** The last takeDamage call's concentration save, as a readable line; not saved. */
  concentrationCheck?: string
  /** Monotonic counter stamped onto InventoryItem.equippedAt on every equip transition -- not persisted itself, just re-seeded above any equippedAt already present in loaded inventory. */
  private equipCounter: number

  constructor(params: CharacterOptions) {
    for (const [ability, score] of Object.entries(params.abilityScores) as [Ability, number][]) {
      if (!Number.isInteger(score) || score < 1 || score > 30) {
        throw new Error(
          `Ability score ${ability} must be an integer between 1 and 30, got ${score}.`,
        )
      }
    }
    if (params.maxHP <= 0) {
      throw new Error(`maxHP must be positive, got ${params.maxHP}.`)
    }
    if (!Number.isInteger(params.ac) || params.ac < 1) {
      throw new Error(`ac must be a positive integer, got ${params.ac}.`)
    }
    const hp = params.hp ?? params.maxHP
    if (hp < 0) {
      throw new Error(`hp can't be negative, got ${hp}.`)
    }

    this.name = params.name
    this.abilityScores = params.abilityScores
    this.maxHP = params.maxHP
    this.hp = hp
    this.ac = params.ac
    this.proficiencyBonus = params.proficiencyBonus ?? 2
    this.deathSaveSuccesses = params.deathSaveSuccesses ?? 0
    this.deathSaveFailures = params.deathSaveFailures ?? 0
    this.xp = params.xp ?? 0
    this.race = params.race
    this.characterClass = params.characterClass
    this.subclass = params.subclass
    this.background = params.background
    this.backgroundFeat = params.backgroundFeat
    this.level = params.level
    this.speed = params.speed
    this.proficiencies = params.proficiencies
    this.expertise = params.expertise
    this.savingThrowProficiencies = params.savingThrowProficiencies
    this.inventory = params.inventory ?? []
    this.traits = params.traits ?? []
    this.spells = params.spells ?? []
    this.weaponMasteries = params.weaponMasteries ?? []
    this.conditions = params.conditions ?? []
    this.feats = params.feats ?? []
    this.tempHP = params.tempHP ?? 0
    this.tempHPSource = params.tempHPSource
    this.tempHPExpiry = params.tempHPExpiry
    this.concentration = params.concentration
    this.hitDiceRemaining = params.hitDiceRemaining ?? (params.level ?? 1)
    this.resources = params.resources ?? []
    this.hasInspiration = params.hasInspiration ?? false
    this.gold = params.gold ?? 0
    this.persona = params.persona
    this.alignment = params.alignment
      ? {
          lawChaos: clampAlignmentAxis(params.alignment.lawChaos),
          goodEvil: clampAlignmentAxis(params.alignment.goodEvil),
          ...(params.alignment.history?.length ? { history: params.alignment.history.slice(-MAX_ALIGNMENT_HISTORY) } : {}),
        }
      : undefined
    this.isPlayerCharacter = params.isPlayerCharacter ?? false
    this.equipCounter = Math.max(0, ...(params.inventory?.map(i => i.equippedAt ?? 0) ?? [0]))
  }

  /* -- status getters -- */

  /**
   * True once death save failures reach 3, or independently once Exhaustion reaches level 6
   * (the 2024 rule's exhaustion-death path). A dead character can no longer roll death saves.
   */
  isDead(): boolean {
    return (this.hp <= 0 && this.deathSaveFailures >= 3) || this.exhaustionLevel() >= 6
  }

  /**
   * True at 0 hp, as long as the character isn't dead -- via either death-save path (3 failures)
   * or independently via Exhaustion reaching level 6, so the two getters never both report true.
   */
  isUnconscious(): boolean {
    return this.hp <= 0 && !this.isDead()
  }

  /**
   * Rolls a flat d20 death saving throw (DC 10, no modifiers -- 5e death saves never get one).
   * A nat 20 revives the character to 1 hp and resets both counters, rather than just
   * counting as an extra success. A nat 1 counts as two failures. Both counters cap at 3.
   * Throws if the character isn't currently unconscious, is already dead, or is stable (3
   * successes -- they stop rolling until damage restarts their death saves, see takeDamage).
   */
  rollDeathSave(): { roll: D20RollResult; success: boolean } {
    if (this.isDead()) {
      throw new Error(`${this.name} is dead and cannot make death saves.`)
    }
    if (this.deathSaveSuccesses >= 3) {
      throw new Error(`${this.name} is stable and doesn't make death saves.`)
    }
    if (!this.isUnconscious()) {
      throw new Error(
        `${this.name} is not unconscious and cannot make death saves.`,
      )
    }
    // 2024: Exhaustion's -2 per level applies to every d20 test, death saves included.
    const result = rollCheck(10, { modifier: -this.exhaustionPenalty() })
    if (result.roll.isCriticalHit) {
      this.hp = 1
      this.deathSaveSuccesses = 0
      this.deathSaveFailures = 0
      this.removeCondition("Unconscious")
    } else if (result.roll.isCriticalMiss) {
      this.deathSaveFailures = Math.min(this.deathSaveFailures + 2, 3)
    } else if (result.success) {
      this.deathSaveSuccesses = Math.min(this.deathSaveSuccesses + 1, 3)
    } else {
      this.deathSaveFailures = Math.min(this.deathSaveFailures + 1, 3)
    }
    return { roll: result.roll, success: result.success }
  }

  /** Stabilizes a dying character (Medicine DC 10, Spare the Dying): stable is 3 successes, so damage restarts their saves (see takeDamage). */
  stabilize(): void {
    if (!this.isUnconscious()) throw new Error(`${this.name} isn't dying, so there's nothing to stabilize.`)
    this.deathSaveSuccesses = 3
    this.deathSaveFailures = 0
  }

  /**
   * The scores every mechanic reads: each is the higher of the base score and any value an equipped
   * item or a trait sets it to. `abilityScores` stays the base, which level-up/ASI/feats change and
   * toJSON saves.
   */
  effectiveAbilityScores(): AbilityScores {
    const sources = [...this.inventory.filter(i => i.equipped), ...this.traits]
    const scores = { ...this.abilityScores }
    for (const ability of Object.keys(scores) as Ability[]) {
      for (const source of sources) scores[ability] = Math.max(scores[ability], source.abilityScores?.[ability] ?? 0)
    }
    return scores
  }

  /** The modifier for one of this character's effective ability scores. */
  abilityModifier(ability: Ability): number {
    return abilityModifier(this.effectiveAbilityScores()[ability])
  }

  /**
   * Runs a change to inventory or traits, then moves max HP with the effective Con modifier: by the
   * change x level (5e: Con counts for every level). A gain raises hp too, unless at 0 hp; a loss only
   * clamps hp. Max HP never drops below 1, so the sheet always loads again.
   */
  private withConTracking<T>(change: () => T): T {
    const before = this.abilityModifier("con")
    const result = change()
    const delta = (this.abilityModifier("con") - before) * (this.level ?? 1)
    if (delta !== 0) {
      this.maxHP = Math.max(1, this.maxHP + delta)
      this.hp = delta > 0 && this.hp > 0 ? this.hp + delta : Math.min(this.hp, this.maxHP)
    }
    return result
  }

  /** Lowercase damage types resisted by an equipped item or a trait. */
  resistances(): string[] {
    const sources = [...this.inventory.filter(i => i.equipped), ...this.traits]
    return [...new Set(sources.flatMap(s => s.resistances ?? []).map(r => r.trim().toLowerCase()))]
  }

  /** The equipped item or trait that resists `damageType`, if any. */
  resistanceSource(damageType: string): string | undefined {
    const type = damageType.trim().toLowerCase()
    return [...this.inventory.filter(i => i.equipped), ...this.traits].find(s =>
      s.resistances?.some(r => r.trim().toLowerCase() === type),
    )?.name
  }

  /**
   * Rolls a d20 ability check or saving throw (the same underlying mechanic in 5e) using this
   * character's stored modifier, adding the proficiency bonus only when `proficient` is set.
   * `isSavingThrow` disambiguates the two: several conditions (Restrained, the incapacitating
   * conditions) treat checks and saves differently -- an incapacitated character throws on an
   * ability-check call but not a saving-throw call, and Restrained/auto-fail effects only apply
   * to saves. Equipment/trait bonuses split by mode too: `equipmentSavingThrowBonus()` feeds
   * save-mode calls, `equipmentAbilityCheckBonus()` feeds check-mode calls (a Stone of Good Luck
   * carries both; a Ring of Protection only the former).
   * Exhaustion's cumulative -2-per-level penalty applies to both. Neither checks nor saves
   * treat a natural 20 or 1 specially (the 2024 rules reserve that for attack rolls; death
   * saves have their own rule in rollDeathSave) -- an unconditional condition-based auto-fail
   * (e.g. Paralyzed's Str/Dex auto-fail) fails the save regardless of the roll.
   *
   * `requiresAction` (default true) narrows the incapacitation throw to match the SRD's actual
   * text -- "can't take actions or reactions" -- rather than blocking every ability check. Pass
   * `requiresAction: false` for a check that isn't part of taking an action (e.g. a reactive
   * Perception check), which an incapacitated character can still legally make.
   *
   * `requiresSight`/`requiresHearing` (ability-check mode only -- ignored when `isSavingThrow` is
   * true, since neither condition's SRD text touches saves) auto-fail the check when Blinded or
   * Deafened is active, per each condition's own unconditional "automatically fails any ability
   * check that requires sight/hearing" text.
   */
  rollAbilityCheck(
    ability: Ability,
    dc: number,
    options?: {
      proficient?: boolean
      /** Adds the proficiency bonus a second time (implies proficient). */
      expertise?: boolean
      advantage?: boolean
      disadvantage?: boolean
      isSavingThrow?: boolean
      requiresAction?: boolean
      requiresSight?: boolean
      requiresHearing?: boolean
      /** A situational flat bonus, e.g. cover's +2/+5 on a Dex save. */
      bonus?: number
    },
  ): CheckResult {
    const {
      proficient,
      expertise,
      advantage,
      disadvantage,
      isSavingThrow,
      requiresAction = true,
      requiresSight,
      requiresHearing,
      bonus = 0,
    } = options ?? {}
    if (this.isIncapacitated() && !isSavingThrow && requiresAction) {
      throw new Error(`${this.name} is incapacitated and cannot take actions.`)
    }

    const effects = activeConditionEffects(this.conditions)
    let conditionDisadvantage = false
    let autoFail = false
    if (isSavingThrow) {
      ;({ autoFail, disadvantage: conditionDisadvantage } = saveConditionEffects(this.conditions, ability))
    } else {
      if (effects.some(e => e.disadvantageOnAbilityChecks)) {
        conditionDisadvantage = true
      }
      if (requiresSight && effects.some(e => e.autoFailSightChecks)) {
        autoFail = true
      }
      if (requiresHearing && effects.some(e => e.autoFailHearingChecks)) {
        autoFail = true
      }
    }

    let modifier = this.abilityModifier(ability)
    // An omitted `proficient` on a save falls back to the sheet's saving-throw proficiencies.
    const isProficient = proficient ?? (isSavingThrow === true && (this.savingThrowProficiencies?.includes(ability) ?? false))
    if (isProficient || expertise) {
      modifier += this.proficiencyBonus
    }
    if (expertise) {
      modifier += this.proficiencyBonus
    }
    if (isSavingThrow) {
      modifier += this.equipmentSavingThrowBonus()
    } else {
      modifier += this.equipmentAbilityCheckBonus()
    }
    modifier += bonus - this.exhaustionPenalty()

    const result = rollCheck(dc, {
      modifier,
      advantage,
      disadvantage: disadvantage || conditionDisadvantage,
    })
    // No nat-20/nat-1 override on saves: 5e applies that to attack rolls and death saves only.
    if (autoFail) {
      result.success = false
    }
    return result
  }

  /**
   * Rolls an attack against a target AC using this character's stored modifier. Unlike
   * rollAbilityCheck, this applies 5e's hit-override rule: a natural 20 always hits and a
   * natural 1 always misses, regardless of the numeric total vs. AC. Damage is only rolled
   * on a hit, with the crit flag passed through so a crit doubles the dice (not the modifier).
   * `immune` is a third, distinct state from vulnerable/resistant (per the 2024 SRD's own
   * rules text: immunity means no damage of that type at all, not "extra resistant") -- dice
   * are still rolled for narration/transparency, but the total is zeroed afterward.
   *
   * `targetConditions`/`withinFiveFeet` carry the target's condition snapshot rather than a
   * `Character` reference -- attack() has never needed to know about another Character instance.
   * `withinFiveFeet` defaults to false: there's no other range signal available, so the
   * conservative default requires the caller to affirmatively state melee range rather than
   * silently upgrading every unspecified-range attack into an auto-crit/advantage.
   */
  attack(
    ability: Ability,
    damageNotation: string,
    targetAC: number,
    options?: {
      proficient?: boolean
      advantage?: boolean
      disadvantage?: boolean
      vulnerable?: boolean
      resistant?: boolean
      immune?: boolean
      targetConditions?: Condition[]
      withinFiveFeet?: boolean
      /** The attacking weapon's own +N (weapon-slot items never add to other attacks); damage is flat, not doubled on a crit. */
      weaponAttackBonus?: number
      weaponDamageBonus?: number
      /** Set for a weapon attack, so traits limited to one kind (Archery) apply only there. */
      weaponKind?: WeaponKind
    },
  ): AttackResult {
    const {
      // A character attacks with their own weapons, so proficiency is the default (character_attack and encounter_attack share it).
      proficient = true,
      advantage,
      disadvantage,
      vulnerable,
      resistant,
      immune,
      targetConditions,
      withinFiveFeet = false,
      weaponAttackBonus = 0,
      weaponDamageBonus = 0,
      weaponKind,
    } = options ?? {}

    return resolveAttack({
      attackerName: this.name,
      attackerConditions: this.conditions,
      modifier:
        this.abilityModifier(ability) + (proficient ? this.proficiencyBonus : 0) + this.equipmentAttackBonus(weaponKind) + weaponAttackBonus,
      targetAC,
      damageNotation,
      damageBonus: this.equipmentDamageBonus(weaponKind) + weaponDamageBonus,
      advantage,
      disadvantage,
      vulnerable,
      resistant,
      immune,
      targetConditions,
      withinFiveFeet,
      critOn: this.critOn(),
    })
  }

  /** True when XP has reached the next level's threshold (and the character is below 20): offer level_up_character. */
  canLevelUp(): boolean {
    const level = this.level ?? 1
    return level < 20 && this.xp >= xpThresholdForLevel(level + 1)
  }

  /** Lowest d20 face that crits: a Champion's Improved Critical (19) at level 3, Superior Critical (18) at 15. */
  critOn(): number {
    if (this.subclass !== "Champion") return 20
    const level = this.level ?? 1
    return level >= 15 ? 18 : level >= 3 ? 19 : 20
  }

  /**
   * Reduces hp, clamped at 0. `tempHP` absorbs damage first -- only the remainder reduces hp.
   * Also adds the "Unconscious" condition once hp reaches 0, unless the character is already
   * dead (e.g. from Exhaustion 6) -- keeps the conditions list in sync with
   * isUnconscious()/isDead() rather than letting the two "is this character down"
   * representations disagree. Damage to a character already at 0 hp adds death-save failures
   * instead (see the comments inside). A `damageType` the character resists (see resistances()) is
   * halved, rounding down, before anything else. Returns the resulting hp.
   */
  takeDamage(amount: number, options?: { critical?: boolean; damageType?: string }): number {
    if (amount < 0) throw new Error(`Damage can't be negative, got ${amount}.`)
    if (options?.damageType && this.resistanceSource(options.damageType)) amount = Math.floor(amount / 2)
    const spell = this.concentration
    const hp = this.loseHP(amount, options)
    this.concentrationCheck = undefined
    if (spell && amount > 0) {
      if (hp === 0) {
        this.concentration = undefined
        this.concentrationCheck = `${this.name} drops to 0 HP and loses concentration on ${spell}`
      } else {
        // 5e (2024): a Constitution save, DC 10 or half the damage (max 30), or concentration ends.
        const dc = Math.min(30, Math.max(10, Math.floor(amount / 2)))
        const save = this.rollAbilityCheck("con", dc, { isSavingThrow: true, proficient: this.savingThrowProficiencies?.includes("con") ?? false })
        if (!save.success) this.concentration = undefined
        this.concentrationCheck = `${this.name} CON save ${save.roll.total} vs DC ${dc}: ${save.success ? "keeps" : "loses"} concentration on ${spell}`
      }
    }
    return hp
  }

  private loseHP(amount: number, options?: { critical?: boolean }): number {
    const absorbed = Math.min(this.tempHP, amount)
    this.tempHP -= absorbed
    const remaining = amount - absorbed
    if (this.hp === 0) {
      // 5e: damage at 0 hp is a failed death save (two on a critical); damage >= max hp kills outright.
      if (remaining > 0 && !this.isDead()) {
        if (this.deathSaveSuccesses >= 3) this.deathSaveSuccesses = 0 // only a stable character hit again starts over
        this.deathSaveFailures =
          remaining >= this.maxHP ? 3 : Math.min(this.deathSaveFailures + (options?.critical ? 2 : 1), 3)
      }
      return this.hp
    }
    const overflow = remaining - this.hp
    this.hp = Math.max(this.hp - remaining, 0)
    if (this.hp === 0 && !this.isDead()) {
      this.addCondition("Unconscious")
      // 5e massive damage: what's left after dropping to 0 is at least max hp -> instant death.
      if (overflow >= this.maxHP) this.deathSaveFailures = 3
    }
    return this.hp
  }

  /**
   * Grants temporary hit points. Doesn't stack additively -- takes the higher of the current and
   * new value, per 5e's rule. When the new grant wins (its `amount` is >= the current `tempHP`),
   * its optional `source`/`expiresIn` replace whatever was stored before -- a losing (lower)
   * grant's metadata never applies, consistent with `tempHP` itself not stacking. Returns the
   * resulting tempHP.
   */
  addTempHP(
    amount: number,
    options?: { source?: string; expiresIn?: { rounds: number } | { rest: "shortRest" | "longRest" } },
  ): number {
    if (amount >= this.tempHP) {
      this.tempHP = amount
      this.tempHPSource = options?.source
      this.tempHPExpiry = options?.expiresIn
        ? "rounds" in options.expiresIn
          ? { type: "rounds", roundsRemaining: options.expiresIn.rounds }
          : { type: "rest", recharge: options.expiresIn.rest }
        : undefined
    }
    return this.tempHP
  }

  /** Clears `tempHP` (and its source/expiry) to 0 -- shared by expiry paths in tickConditions/shortRest/longRest. Does not touch hp. */
  private clearTempHP(): void {
    this.tempHP = 0
    this.tempHPSource = undefined
    this.tempHPExpiry = undefined
  }

  /**
   * Increases hp, clamped at maxHP. Once hp is above 0 it also clears both death save counters
   * (regaining any hp -- even 1 -- ends the dying state in 5e) and removes "Unconscious"; healing
   * 0 at 0 hp changes nothing. Returns the resulting hp. Throws for a dead character -- healing doesn't revive the
   * dead (and longRest()/spendHitDice() heal through here, so they refuse too).
   */
  heal(amount: number): number {
    if (amount < 0) throw new Error(`Healing can't be negative, got ${amount}.`)
    if (this.isDead()) throw new Error(`${this.name} is dead and can't be healed.`)
    const wasDown = this.hp === 0
    this.hp = Math.min(this.hp + amount, this.maxHP)
    if (this.hp > 0) {
      this.deathSaveSuccesses = 0
      this.deathSaveFailures = 0
      // Only waking from 0 HP: a Sleep target stays Unconscious when healed.
      if (wasDown) this.removeCondition("Unconscious")
    }
    return this.hp
  }

  /**
   * Levels up by one, per the 5e rule: hp max (and current hp) increases by the hit die
   * (rolled, or the fixed average `floor(dieSize / 2) + 1` when `roll: false`) plus the
   * con modifier, and the proficiency bonus is recomputed for the new level. `hitDieSize`
   * is caller-resolved (e.g. from an SRD class's hit die) -- this class stays SRD-agnostic.
   * Throws if already at level 20 (5e's level cap).
   */
  levelUp(
    hitDieSize: number,
    options?: { roll?: boolean },
  ): {
    newLevel: number
    hpGained: number
    newProficiencyBonus: number
    /** XP threshold for the level after this one, or null if already at the level 20 cap. */
    xpForNextLevel: number | null
  } {
    const roll = options?.roll ?? true
    const currentLevel = this.level ?? 1
    if (currentLevel >= 20) {
      throw new Error(`${this.name} is already at the level cap (20).`)
    }
    const newLevel = currentLevel + 1
    const hitDieResult = roll ? rollDie(hitDieSize) : Math.floor(hitDieSize / 2) + 1
    // 5e: a level never grants less than 1 hp, even with a negative Constitution modifier.
    const hpGained = Math.max(1, hitDieResult + this.abilityModifier("con"))

    this.level = newLevel
    this.maxHP += hpGained
    // A downed (or dead) character stays at 0 -- gaining max hp doesn't heal them.
    if (this.hp > 0) this.hp += hpGained
    this.proficiencyBonus = proficiencyBonusForLevel(newLevel)
    this.hitDiceRemaining += 1
    // A milestone level-up still leaves XP that matches the level, so the next threshold makes sense.
    this.xp = Math.max(this.xp, xpThresholdForLevel(newLevel))

    return {
      newLevel,
      hpGained,
      newProficiencyBonus: this.proficiencyBonus,
      xpForNextLevel: newLevel < 20 ? xpThresholdForLevel(newLevel + 1) : null,
    }
  }

  /**
   * Spends `count` hit dice on a short rest to heal: rolls (or averages, matching `levelUp`'s
   * `roll: false` convention) `count` independent `hitDieSize` dice, adds the Constitution
   * modifier to each and floors each individual die's contribution at 0 (so a low-Constitution
   * character never loses hp from spending a hit die), heals the total via `heal()`, and
   * decrements `hitDiceRemaining` by `count`. Throws if `count` is less than 1 or exceeds
   * `hitDiceRemaining`.
   */
  spendHitDice(
    count: number,
    hitDieSize: number,
    options?: { roll?: boolean },
  ): { rolls: number[]; hpGained: number } {
    if (count < 1) {
      throw new Error(`count must be at least 1, got ${count}.`)
    }
    if (count > this.hitDiceRemaining) {
      throw new Error(
        `${this.name} only has ${this.hitDiceRemaining} hit dice remaining, cannot spend ${count}.`,
      )
    }
    const roll = options?.roll ?? true
    const conMod = this.abilityModifier("con")
    const rolls = Array.from({ length: count }, () =>
      roll ? rollDie(hitDieSize) : Math.floor(hitDieSize / 2) + 1,
    )
    const hpGained = rolls.reduce((sum, r) => sum + Math.max(r + conMod, 0), 0)
    this.heal(hpGained)
    this.hitDiceRemaining -= count
    return { rolls, hpGained }
  }

  /** Adds an active condition by name -- see `addConditionToList` for the stacking/dedupe rules. */
  addCondition(
    name: string,
    options?: { level?: number; roundsRemaining?: number; kind?: "buff" | "debuff"; note?: string; acBonus?: number; sourceCaster?: string },
  ): void {
    this.conditions = addConditionToList(this.conditions, name, options)
    // 5e: concentration ends when the caster is Incapacitated (or worse).
    if (this.isIncapacitated()) this.concentration = undefined
  }

  /** Removes an active condition by name -- see `removeConditionFromList` for the Exhaustion-level rule. */
  removeCondition(name: string, options?: { levels?: number }): void {
    this.conditions = removeConditionFromList(this.conditions, name, options)
  }

  /** True if a condition with this name is active. */
  hasCondition(name: string): boolean {
    return this.conditions.some(c => c.name === name)
  }

  /** Current Exhaustion level, or 0 if not active. */
  exhaustionLevel(): number {
    return this.conditions.find(c => c.name === "Exhaustion")?.level ?? 0
  }

  /** 2024 Exhaustion penalty to every d20 test: 2 per level. */
  exhaustionPenalty(): number {
    return exhaustionPenalty(this.conditions)
  }

  /** True if any active condition blocks taking actions (Incapacitated, Paralyzed, Stunned, Unconscious, Petrified). */
  isIncapacitated(): boolean {
    return activeConditionEffects(this.conditions).some(e => e.incapacitated)
  }

  /**
   * `speed` adjusted for active conditions: Grappled/Restrained reduce it to 0 per the SRD;
   * otherwise Exhaustion reduces it by 5 ft per level (2024 rule), floored at 0. Returns
   * undefined when `speed` was never set -- there's nothing to reduce.
   */
  effectiveSpeed(): number | undefined {
    if (this.speed === undefined) return undefined
    if (this.hasCondition("Grappled") || this.hasCondition("Restrained")) {
      return 0
    }
    return Math.max(0, this.speed - 5 * this.exhaustionLevel())
  }

  private equippedBonusSum(
    field: "acBonus" | "attackBonus" | "damageBonus" | "savingThrowBonus" | "abilityCheckBonus",
    exceptWeapons = false,
  ): number {
    return this.inventory
      .filter(i => i.equipped && !(exceptWeapons && i.slot === "weapon"))
      .reduce((sum, i) => sum + (i[field] ?? 0), 0)
  }

  /** Same shape as equippedBonusSum, but over traits -- always active, no equipped filter. */
  private traitBonusSum(
    field: "acBonus" | "attackBonus" | "damageBonus" | "savingThrowBonus" | "abilityCheckBonus",
    weaponKind?: WeaponKind,
  ): number {
    return this.traits.filter(t => !t.appliesTo || t.appliesTo === weaponKind).reduce((sum, t) => sum + (t[field] ?? 0), 0)
  }

  /** `ac` plus the acBonus of every currently-equipped inventory item, trait, and active condition/buff (e.g. Shield of Faith +2). */
  effectiveAC(): number {
    const condBonus = this.conditions.reduce((sum, c) => sum + (c.acBonus ?? 0), 0)
    return this.ac + this.equippedBonusSum("acBonus") + this.traitBonusSum("acBonus") + condBonus
  }

  /** Sum of attackBonus across every currently-equipped non-weapon item and every trait: bonuses for every attack. A weapon's own bonus counts only when attacking with it (weaponAttack). */
  equipmentAttackBonus(weaponKind?: WeaponKind): number {
    return this.equippedBonusSum("attackBonus", true) + this.traitBonusSum("attackBonus", weaponKind)
  }

  /** Sum of damageBonus across every currently-equipped non-weapon item and every trait; see equipmentAttackBonus. */
  equipmentDamageBonus(weaponKind?: WeaponKind): number {
    return this.equippedBonusSum("damageBonus", true) + this.traitBonusSum("damageBonus", weaponKind)
  }

  /** Sum of savingThrowBonus across every currently-equipped inventory item (e.g. a Ring of Protection) and every trait. */
  equipmentSavingThrowBonus(): number {
    return this.equippedBonusSum("savingThrowBonus") + this.traitBonusSum("savingThrowBonus")
  }

  /** Sum of abilityCheckBonus across every currently-equipped inventory item (e.g. a Stone of Good Luck) and every trait. Applied by rollAbilityCheck in ability-check mode only -- the save-mode counterpart is equipmentSavingThrowBonus. */
  equipmentAbilityCheckBonus(): number {
    return this.equippedBonusSum("abilityCheckBonus") + this.traitBonusSum("abilityCheckBonus")
  }

  /** Adds a permanent trait bonus. Always pushes -- unlike addCondition, two traits can legitimately share a name. */
  addTrait(trait: Trait): void {
    for (const field of BONUS_FIELDS) {
      const value = trait[field]
      if (value !== undefined && (!Number.isInteger(value) || value < TRAIT_BONUS_MIN || value > TRAIT_BONUS_MAX)) {
        throw new Error(
          `Trait "${trait.name}": ${field} must be a whole number from ${TRAIT_BONUS_MIN} to +${TRAIT_BONUS_MAX} (the largest flat always-on bonus a 5e feature grants, e.g. Archery's +2), got ${value}.`,
        )
      }
    }
    this.withConTracking(() => this.traits.push(trait))
  }

  /** Removes the first trait matching `name` (e.g. a feat retrained away). Throws if no trait with that name exists. */
  removeTrait(name: string): void {
    const index = this.traits.findIndex(t => t.name === name)
    if (index === -1) {
      throw new Error(`"${name}" is not among ${this.name}'s traits.`)
    }
    this.withConTracking(() => this.traits.splice(index, 1))
  }

  /**
   * Unequips just enough of the currently-equipped items in `slot` to leave room for one more,
   * per SLOT_CAPS. Evicts by true equip recency (InventoryItem.equippedAt), not array position --
   * re-equipping an item bumps it back to "newest" even if it was added to the inventory long
   * ago. Returns the names of anything it unequipped. No-op for an uncapped/undefined slot.
   */
  private makeRoomInSlot(
    slot?: InventoryItem["slot"],
    options?: { hand?: "main" | "off" | "ranged"; twoHanded?: boolean; exclude?: InventoryItem },
  ): string[] {
    if (slot === "shield") {
      const toUnequip = this.inventory.filter(
        i => i !== options?.exclude && i.equipped && (i.slot === "shield" || (i.slot === "weapon" && i.hand === "off")),
      )
      for (const i of toUnequip) {
        i.equipped = false
        i.hand = undefined
      }
      return toUnequip.map(i => i.name)
    }
    if (slot === "weapon" && options?.hand) {
      const toUnequip = this.inventory.filter(i => {
        if (i === options.exclude || !i.equipped) return false
        if (options.hand === "main") {
          if (i.slot === "weapon" && i.hand === "main") return true
          if (options.twoHanded && (i.slot === "shield" || (i.slot === "weapon" && i.hand === "off"))) return true
          return false
        }
        if (options.hand === "off") {
          return i.slot === "shield" || (i.slot === "weapon" && i.hand === "off")
        }
        if (options.hand === "ranged") {
          return i.slot === "weapon" && i.hand === "ranged"
        }
        return false
      })
      for (const i of toUnequip) {
        i.equipped = false
        i.hand = undefined
      }
      return toUnequip.map(i => i.name)
    }
    const cap = slot ? SLOT_CAPS[slot] : undefined
    if (cap === undefined) return []
    const equippedInSlot = this.inventory
      .filter(i => i !== options?.exclude && i.equipped && i.slot === slot)
      .sort((a, b) => (a.equippedAt ?? 0) - (b.equippedAt ?? 0))
    if (equippedInSlot.length < cap) return []
    const toUnequip = equippedInSlot.slice(0, equippedInSlot.length - cap + 1)
    for (const i of toUnequip) {
      i.equipped = false
      i.hand = undefined
    }
    return toUnequip.map(i => i.name)
  }

  /** Marks an inventory entry equipped and stamps it with the next equip-order counter value. */
  private markEquipped(item: InventoryItem): void {
    item.equipped = true
    item.equippedAt = ++this.equipCounter
  }

  /**
   * Adds a new inventory entry (always pushes -- unlike addCondition, two items can
   * legitimately share a name, e.g. two +1 daggers). Returns the names of anything
   * auto-unequipped to make room, if `equipped: true` was requested into a capped slot
   * (see SLOT_CAPS) that was already full. Throws if `slot: "armor"` is paired with an
   * implausibly large `acBonus` (> 5) -- almost always a caller mistake of pasting an armor's
   * full AC rating in place of its magical bonus over Character.ac (see effectiveAC()).
   */
  addItem(item: Omit<InventoryItem, "equipped"> & { equipped?: boolean }): { unequipped: string[] } {
    const { equipped = false, ...rest } = item
    if (rest.slot === "armor" && (rest.acBonus ?? 0) > 5) {
      throw new Error(
        `acBonus ${rest.acBonus} for a slot:"armor" item looks like a full AC rating, not a bonus -- pass only the item's magical bonus on top of Character.ac (e.g. +1 Chain Mail -> acBonus: 1).`,
      )
    }
    // A counted item joins a carried stack of the same name instead of becoming a second entry.
    const stack = rest.quantity !== undefined ? this.inventory.find(i => i.name.toLowerCase() === rest.name.toLowerCase()) : undefined
    if (stack) {
      stack.quantity = (stack.quantity ?? 1) + rest.quantity!
      return equipped && !stack.equipped ? this.equipItem(stack.name) : { unequipped: [] }
    }
    const entry: InventoryItem = { ...rest, equipped: false }
    this.inventory.push(entry)
    if (!equipped) {
      return { unequipped: [] }
    }
    return this.withConTracking(() => {
      const unequipped = this.makeRoomInSlot(entry.slot, { hand: entry.hand, exclude: entry })
      this.markEquipped(entry)
      return { unequipped }
    })
  }

  /**
   * Equips an inventory entry matching `name` (or the exact entry at `index` when supplied).
   * Optionally assigns a specific weapon `hand` ("main" | "off" | "ranged"), allowing moving an
   * already-equipped weapon between Main Hand and Off-Hand or keeping a Ranged weapon alongside dual-wielding.
   */
  equipItem(
    name: string,
    indexOrOptions?: number | { index?: number; hand?: "main" | "off" | "ranged"; twoHanded?: boolean },
  ): { unequipped: string[] } {
    const opts = typeof indexOrOptions === "number" ? { index: indexOrOptions } : (indexOrOptions ?? {})
    const byIdx =
      opts.index !== undefined && opts.index >= 0 && opts.index < this.inventory.length && this.inventory[opts.index].name === name
        ? this.inventory[opts.index]
        : undefined
    const item = byIdx ?? this.inventory.find(i => i.name === name && !i.equipped) ?? this.inventory.find(i => i.name === name)
    if (!item) {
      throw new Error(`"${name}" is not in ${this.name}'s inventory.`)
    }
    if (item.equipped && (!opts.hand || item.hand === opts.hand)) {
      return { unequipped: [] }
    }
    return this.withConTracking(() => {
      const unequipped = this.makeRoomInSlot(item.slot, { hand: opts.hand, twoHanded: opts.twoHanded, exclude: item })
      if (opts.hand) item.hand = opts.hand
      this.markEquipped(item)
      return { unequipped }
    })
  }

  /** Unequips an inventory entry matching `name` (or the exact entry at `index` when supplied). Prefers an equipped copy when duplicate names exist. */
  unequipItem(name: string, index?: number): void {
    const byIdx = index !== undefined && index >= 0 && index < this.inventory.length && this.inventory[index].name === name
      ? this.inventory[index]
      : undefined
    const item = byIdx ?? this.inventory.find(i => i.name === name && i.equipped) ?? this.inventory.find(i => i.name === name)
    if (!item) {
      throw new Error(`"${name}" is not in ${this.name}'s inventory.`)
    }
    this.withConTracking(() => {
      item.equipped = false
      item.hand = undefined
    })
  }

  /**
   * Removes an inventory entry matching `name` (or at `index` when supplied): `count` of a
   * stack, or the whole entry when count is omitted or covers the rest. Throws if no item with that name exists.
   */
  removeItem(name: string, count?: number, index?: number): void {
    const resolvedIndex =
      index !== undefined && index >= 0 && index < this.inventory.length && this.inventory[index].name === name
        ? index
        : this.inventory.findIndex(i => i.name === name && !i.equipped) >= 0
          ? this.inventory.findIndex(i => i.name === name && !i.equipped)
          : this.inventory.findIndex(i => i.name === name)
    if (resolvedIndex === -1) {
      throw new Error(`"${name}" is not in ${this.name}'s inventory.`)
    }
    const item = this.inventory[resolvedIndex]
    if (count !== undefined && count < (item.quantity ?? 1)) {
      item.quantity = (item.quantity ?? 1) - count
      return
    }
    this.withConTracking(() => this.inventory.splice(resolvedIndex, 1))
  }

  /** Records a spell, replacing an entry of the same name; with free uses, adds or updates their resource. */
  addSpell(spell: SheetSpell, freeUses?: number, recharge: Resource["recharge"] = "longRest"): void {
    this.spells = [...this.spells.filter(s => s.name !== spell.name), { ...spell, ...(freeUses ? { free: true } : {}) }]
    if (freeUses) this.addResource(freeCastResource(spell.name), freeUses, recharge)
    else this.resources = this.resources.filter(r => r.name !== freeCastResource(spell.name))
  }

  /** Removes a recorded spell and its free-cast resource. Throws if it isn't on the sheet. */
  removeSpell(name: string): void {
    if (!this.spells.some(s => s.name === name)) throw new Error(`"${name}" is not among ${this.name}'s spells.`)
    this.spells = this.spells.filter(s => s.name !== name)
    this.resources = this.resources.filter(r => r.name !== freeCastResource(name))
  }

  /** Adds a new named resource pool at full, or updates an existing one's max/recharge (clamping current down if max shrank below it). */
  addResource(name: string, max: number, recharge: Resource["recharge"]): void {
    if (max < 1) throw new Error(`Resource max must be at least 1, got ${max}.`)
    const existing = this.resources.find(r => r.name === name)
    if (existing) {
      // A bigger pool (e.g. Sorcery Points at a new level) adds its new uses now; a smaller one caps current.
      existing.current = Math.min(max, existing.current + Math.max(0, max - existing.max))
      existing.max = max
      existing.recharge = recharge
      return
    }
    this.resources.push({ name, current: max, max, recharge })
  }

  /**
   * Spends `amount` (default 1) from a named resource pool. Returns false without mutating
   * state if `amount` is less than 1, the pool doesn't exist, or it doesn't have enough
   * remaining -- running out of a class resource is normal gameplay state to branch on, not a
   * rule violation, so this reports failure rather than throwing.
   */
  useResource(name: string, amount = 1): boolean {
    const resource = this.resources.find(r => r.name === name)
    if (amount < 1 || !resource || resource.current < amount) {
      return false
    }
    resource.current -= amount
    return true
  }

  /** Looks up a named resource pool, or undefined if it doesn't exist. */
  getResource(name: string): Resource | undefined {
    return this.resources.find(r => r.name === name)
  }

  /** Grants gold. Throws on a negative amount -- a negative grant is a caller bug, not gameplay state. */
  /** Adds a skill, tool, weapon or language proficiency line, once (case-insensitive). Returns false if it was already there. */
  addProficiency(proficiency: string): boolean {
    const entry = proficiency.trim()
    if (!entry) throw new Error("A proficiency needs a name.")
    if (hasSkill(this.proficiencies, entry)) return false
    this.proficiencies = [...(this.proficiencies ?? []), entry]
    return true
  }

  /** Removes a proficiency line (case-insensitive), and its Expertise if it had one. Throws if it isn't on the sheet. */
  removeProficiency(proficiency: string): void {
    if (!hasSkill(this.proficiencies, proficiency)) throw new Error(`"${proficiency}" is not among ${this.name}'s proficiencies.`)
    const other = (list: string[] | undefined) => (list ?? []).filter(p => p.trim().toLowerCase() !== proficiency.trim().toLowerCase())
    this.proficiencies = other(this.proficiencies)
    if (this.expertise) this.expertise = other(this.expertise)
  }

  addGold(amount: number): void {
    if (amount < 0) {
      throw new Error(`addGold amount must be non-negative, got ${amount}.`)
    }
    const gold = roundGold(this.gold + amount)
    // JSON saves Infinity/NaN as null, which loads back as 0 gp.
    if (!Number.isFinite(gold)) throw new Error(`${this.name}'s gold would overflow (${this.gold} + ${amount}).`)
    this.gold = gold
  }

  /**
   * Spends gold. Returns false without mutating state if `amount` is negative or exceeds the
   * current balance -- running out of gold is normal gameplay state to branch on, not a rule
   * violation, mirroring useResource's convention.
   */
  spendGold(amount: number): boolean {
    if (amount < 0 || amount > this.gold) {
      return false
    }
    this.gold = roundGold(this.gold - amount)
    return true
  }

  /**
   * Advances all timed conditions by one round: decrements `roundsRemaining` for each condition
   * that has one, removing any that reach 0. Exhaustion's level (which uses `level`, not
   * `roundsRemaining`) is untouched -- it only changes via addCondition/removeCondition. Also
   * decrements a pending rounds-based `tempHP` expiry the same way, clearing `tempHP` (and its
   * source/expiry) once it reaches 0 -- see `TempHPExpiry`'s comment for why this method, rather
   * than a separate tick call, owns that too. Callers (e.g. a per-turn tool handler) invoke this
   * explicitly; Character stays turn-agnostic.
   */
  tickConditions(): void {
    this.conditions = tickConditionsList(this.conditions)

    if (this.tempHPExpiry?.type === "rounds") {
      const roundsRemaining = this.tempHPExpiry.roundsRemaining - 1
      if (roundsRemaining <= 0) {
        this.clearTempHP()
      } else {
        this.tempHPExpiry = { type: "rounds", roundsRemaining }
      }
    }
  }

  /**
   * Restores every resource pool whose recharge is "shortRest" or "both" to max. Doesn't touch
   * hp or hitDiceRemaining -- spending hit dice on a short rest is a separate, optional
   * spendHitDice() call. Also clears `tempHP` (and its source/expiry) if it carries a
   * `{ type: "rest", recharge: "shortRest" }` expiry -- a grant tied to the next short rest
   * doesn't survive one.
   */
  shortRest(): void {
    // A rest outlasts almost every concentration spell (most run a minute, the longest an hour).
    this.concentration = undefined
    for (const r of this.resources) {
      if (r.recharge === "shortRest" || r.recharge === "both") {
        r.current = r.max
      }
    }
    if (this.tempHPExpiry?.type === "rest" && this.tempHPExpiry.recharge === "shortRest") {
      this.clearTempHP()
    }
  }

  /**
   * Restores hp to maxHP (via heal(), which also clears death saves and removes Unconscious),
   * restores all spent hit dice (2024 rule), restores every "longRest"/"both" resource pool to max, reduces Exhaustion
   * by 1 level, and clears `tempHP` (and its source/expiry) whatever its expiry: 5e temp HP
   * without a stated duration lasts until depleted or a long rest.
   */
  longRest(): void {
    // 5e (2014 and 2024): a long rest needs at least 1 hp to start.
    if (this.hp === 0 && !this.isDead()) throw new Error(`${this.name} is at 0 hp and can't benefit from a long rest.`)
    this.heal(this.maxHP)
    this.concentration = undefined
    this.hitDiceRemaining = this.level ?? 1
    for (const r of this.resources) {
      if (r.recharge === "longRest" || r.recharge === "both") {
        r.current = r.max
      }
    }
    this.removeCondition("Exhaustion", { levels: 1 })
    this.clearTempHP()
  }

  /** Sets Heroic Inspiration. Doesn't stack/count -- 2024's Heroic Inspiration is a single yes/no flag. */
  grantInspiration(): void {
    this.hasInspiration = true
  }

  /**
   * Spends Heroic Inspiration, returning true if it was available. Per the 2024 rules,
   * Heroic Inspiration is a reroll (see a die's result, then reroll and keep the new result --
   * not advantage granted before rolling), and applies to any die roll, not just d20s. This
   * method only tracks whether the resource was available to spend; the caller re-invokes
   * whichever roll it wants to redo and keeps the new result.
   */
  useInspiration(): boolean {
    if (!this.hasInspiration) return false
    this.hasInspiration = false
    return true
  }

  /**
   * Merges defined fields into this character's persona, creating one if absent. Fields
   * omitted from `updates` are left untouched -- mirrors Campaign.updateNPC's convention so a
   * partial update (e.g. just a new `bondToPlayer`) can't blank out the rest of the profile.
   * A freshly-created persona needs `voice` supplied in `updates` (it has no sensible default);
   * omitting it on first creation just leaves it as an empty string rather than throwing.
   */
  setPersona(
    updates: Partial<Omit<CharacterPersona, "bonds">> & { bonds?: Record<string, CompanionBond | null> },
  ): CharacterPersona {
    const { bonds: bondUpdates, ...rest } = updates
    const defined = Object.fromEntries(
      Object.entries(rest).filter(([, v]) => v !== undefined),
    )
    const next: CharacterPersona = { voice: "", ...this.persona, ...defined }
    if (bondUpdates !== undefined) {
      const merged: Record<string, CompanionBond> = { ...(this.persona?.bonds ?? {}) }
      for (const [rawKey, rawVal] of Object.entries(bondUpdates)) {
        const key = rawKey.trim().replace(/^["']+|["']+$/g, "").trim()
        if (!key) continue
        // Remove any existing entry that matches case-insensitively to prevent duplicate keys.
        const keyLower = key.toLowerCase()
        for (const existingKey of Object.keys(merged)) {
          if (existingKey.toLowerCase() === keyLower) delete merged[existingKey]
        }
        if (rawVal === null || !rawVal.stance?.trim()) continue
        merged[key] = {
          stance: rawVal.stance.trim(),
          ...(rawVal.note?.trim() ? { note: rawVal.note.trim() } : {}),
        }
      }
      if (Object.keys(merged).length > 0) next.bonds = merged
      else delete next.bonds
    }
    this.persona = next
    return this.persona
  }

  /** Initializes or sets a character's 2-axis alignment baseline from a preset and/or exact coordinates. */
  setAlignment(input: {
    preset?: AlignmentPreset
    lawChaos?: number
    goodEvil?: number
    reason?: string
    at?: string
  }): AlignmentSummary {
    const base = input.preset
      ? alignmentFromPreset(input.preset)
      : {
          lawChaos: this.alignment?.lawChaos ?? 0,
          goodEvil: this.alignment?.goodEvil ?? 0,
        }
    const lawChaos = clampAlignmentAxis(input.lawChaos ?? base.lawChaos)
    const goodEvil = clampAlignmentAxis(input.goodEvil ?? base.goodEvil)
    const history: AlignmentShift[] = this.alignment?.history ? [...this.alignment.history] : []
    if (input.reason?.trim()) {
      history.push({
        lawDelta: 0,
        goodDelta: 0,
        reason: input.reason.trim(),
        ...(input.at ? { at: input.at } : {}),
      })
    }
    this.alignment = {
      lawChaos,
      goodEvil,
      ...(history.length > 0 ? { history: history.slice(-MAX_ALIGNMENT_HISTORY) } : {}),
    }
    return alignmentSummary(this.alignment)
  }

  /** Shifts a character's 2-axis alignment dynamically based on an in-play deed or choice. */
  shiftAlignment(input: {
    lawDelta?: number
    goodDelta?: number
    reason: string
    at?: string
  }): {
    before: { lawChaos: number; goodEvil: number; label: AlignmentPreset }
    after: AlignmentSummary
    crossedBoundary: boolean
  } {
    const lawDelta = Math.round(input.lawDelta ?? 0)
    const goodDelta = Math.round(input.goodDelta ?? 0)
    if (lawDelta === 0 && goodDelta === 0) {
      throw new Error("Alignment shift requires a non-zero lawDelta or goodDelta.")
    }
    const reason = input.reason.trim()
    if (!reason) throw new Error("Alignment shift requires a short reason.")
    const prevLaw = this.alignment?.lawChaos ?? 0
    const prevGood = this.alignment?.goodEvil ?? 0
    const before = {
      lawChaos: prevLaw,
      goodEvil: prevGood,
      label: alignmentLabel({ lawChaos: prevLaw, goodEvil: prevGood }),
    }
    const nextLaw = clampAlignmentAxis(prevLaw + lawDelta)
    const nextGood = clampAlignmentAxis(prevGood + goodDelta)
    const history = [...(this.alignment?.history ?? []), {
      lawDelta: nextLaw - prevLaw,
      goodDelta: nextGood - prevGood,
      reason,
      ...(input.at ? { at: input.at } : {}),
    }].slice(-MAX_ALIGNMENT_HISTORY)
    this.alignment = { lawChaos: nextLaw, goodEvil: nextGood, history }
    const after = alignmentSummary(this.alignment)
    return { before, after, crossedBoundary: before.label !== after.label }
  }

  /** Records a gained feat by name. Unlike addCondition, this never dedupes -- 5e explicitly allows retaking "Ability Score Improvement" multiple times. */
  addFeat(name: string): void {
    this.feats.push(name)
  }

  /** Rolls a full set of 4d6-drop-lowest ability scores, one per ability. */
  static rollAbilityScores(): Record<Ability, AbilityScoreRollResult> {
    const abilities: Ability[] = ["str", "dex", "con", "int", "wis", "cha"]
    const scores: Record<Ability, AbilityScoreRollResult> = {} as Record<
      Ability,
      AbilityScoreRollResult
    >
    for (const ability of abilities) {
      scores[ability] = roll4d6DropLowest()
    }

    return scores
  }

  /**
   * Reconstructs a Character from the plain data produced by toJSON(). Also accepts
   * pre-existing saved data whose `conditions` is still a plain `string[]` (this class's
   * conditions shape used to be a bare name) -- each entry normalizes through
   * `normalizeCondition` rather than crashing on load. Likewise accepts pre-existing saved
   * data whose `equipment` is still the old flavor-text `string[]` (before `inventory`
   * replaced it) -- each entry becomes an unequipped, bonus-less InventoryItem.
   */
  static fromJSON(json: CharacterOptions): Character {
    const rawConditions = json.conditions as unknown as (string | Condition)[] | undefined
    const conditions = rawConditions?.map(normalizeCondition)
    const legacyEquipment = (json as unknown as { equipment?: string[] }).equipment
    const inventory =
      json.inventory ?? legacyEquipment?.map(name => ({ name, equipped: false }) as InventoryItem)
    return new Character({ ...json, conditions, inventory })
  }

  /** Plain-data snapshot of this character, suitable for JSON.stringify and characterStore.ts. */
  toJSON(): CharacterOptions {
    return {
      name: this.name,
      abilityScores: this.abilityScores,
      maxHP: this.maxHP,
      hp: this.hp,
      ac: this.ac,
      proficiencyBonus: this.proficiencyBonus,
      deathSaveSuccesses: this.deathSaveSuccesses,
      deathSaveFailures: this.deathSaveFailures,
      xp: this.xp,
      race: this.race,
      characterClass: this.characterClass,
      subclass: this.subclass,
      background: this.background,
      backgroundFeat: this.backgroundFeat,
      level: this.level,
      speed: this.speed,
      proficiencies: this.proficiencies,
      expertise: this.expertise,
      savingThrowProficiencies: this.savingThrowProficiencies,
      inventory: this.inventory,
      traits: this.traits,
      spells: this.spells,
      weaponMasteries: this.weaponMasteries,
      conditions: this.conditions,
      feats: this.feats,
      tempHP: this.tempHP,
      tempHPSource: this.tempHPSource,
      tempHPExpiry: this.tempHPExpiry,
      hitDiceRemaining: this.hitDiceRemaining,
      resources: this.resources,
      hasInspiration: this.hasInspiration,
      gold: this.gold,
      persona: this.persona,
      ...(this.alignment ? { alignment: this.alignment } : {}),
      isPlayerCharacter: this.isPlayerCharacter,
      concentration: this.concentration,
    }
  }
}

/** A lightweight per-character snapshot for a roster/party view -- see characterSummary(). */
export interface CharacterSummary {
  name: string
  isPlayerCharacter: boolean
  level?: number
  hp: number
  maxHP: number
  ac: number
  conditions: Condition[]
  isDead: boolean
  isUnconscious: boolean
}

/**
 * Reduces a Character to the fields worth showing in a roster/party listing (list_characters,
 * get_campaign's partyRoster) without the full character sheet -- `ac` is `effectiveAC()`
 * (equipment-inclusive), not the raw base stat, since "what's their AC right now" is what a
 * roster view needs.
 */
export function characterSummary(character: Character): CharacterSummary {
  return {
    name: character.name,
    isPlayerCharacter: character.isPlayerCharacter,
    level: character.level,
    hp: character.hp,
    maxHP: character.maxHP,
    ac: character.effectiveAC(),
    conditions: character.conditions,
    isDead: character.isDead(),
    isUnconscious: character.isUnconscious(),
  }
}
