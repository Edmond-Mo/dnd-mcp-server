/**
 * MCP tool annotations derived from this server's naming conventions, so every tool gets accurate
 * hints without each registration repeating them. Clients use readOnlyHint to run calls in
 * parallel and retry them, and destructiveHint to warn before a call (the spec defaults a
 * non-read-only tool to destructive, so non-destructive writers say so explicitly).
 */

const READ_ONLY = [
  /^(get|list|srd|lore|ui_get)_/,
  /^roll/,
  /^(oracle|suggest_encounter_difficulty|ability_score_generator|character_ability_check)$/,
]
// a removed condition is trivially re-added, so remove_condition stays non-destructive
// homebrew_add can overwrite a saved entry with replace; the merged character and party writers take remove: true.
const DESTRUCTIVE = [
  /(^|_)(delete|remove)_(?!condition$)/,
  /^(homebrew_add|trim_log|discard_encounter|sell_item|party_member)$/,
  /^character_(item|trait|spell|proficiency)$/,
]
// upsert_* writes the same record however often it's repeated (remove: true included), and isn't marked
// destructive, so the campaign-memory calls the DM makes every scene don't each raise a warning.
const IDEMPOTENT = [/^(update|set|upsert)_/, /_set_/, /^(switch_campaign|encounter_move_token)$/]

/** Tools the DM uses nearly every turn: clients that defer tool definitions load these up front. */
export const ALWAYS_LOAD = new Set([
  "get_campaign", "get_encounter", "encounter_attack", "roll_check", "next_turn",
  "encounter_check", "oracle", "character_ability_check",
  "start_encounter", "apply_damage", "cast_spell", "upsert_npc", "add_log_entry",
])

export interface ToolAnnotations {
  readOnlyHint: boolean
  destructiveHint: boolean
  idempotentHint: boolean
  openWorldHint: boolean
}

export function toolAnnotations(name: string): ToolAnnotations {
  const matches = (patterns: RegExp[]) => patterns.some(p => p.test(name))
  const readOnly = matches(READ_ONLY)
  return {
    readOnlyHint: readOnly,
    destructiveHint: !readOnly && matches(DESTRUCTIVE),
    idempotentHint: readOnly || matches(IDEMPOTENT),
    openWorldHint: false, // everything is local files and dice, no outside services
  }
}
