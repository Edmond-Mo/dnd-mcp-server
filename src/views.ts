/**
 * Read-only projections of saved state, shared by the read tools (get_character, get_encounter,
 * get_campaign) and the dnd:// resources so both always return the same shape. No MCP imports.
 */
import { campaignBrief, type Campaign } from "./campaign.js"
import { alignmentSummary, characterSummary, type Character } from "./character.js"
import type { Encounter } from "./encounter.js"
import { resolvePartyCharacters } from "./party.js"

/** A character's stored sheet plus the status computed from it. */
export function characterView(character: Character) {
  return {
    ...character.toJSON(),
    ...(character.alignment ? { alignmentSummary: alignmentSummary(character.alignment) } : {}),
    isDead: character.isDead(),
    isUnconscious: character.isUnconscious(),
    isIncapacitated: character.isIncapacitated(),
    exhaustionLevel: character.exhaustionLevel(),
    effectiveSpeed: character.effectiveSpeed(),
    effectiveAC: character.effectiveAC(),
  }
}

/** The whole fight: turn order, every combatant, whose turn it is and the next few turns. */
export function encounterView(encounter: Encounter) {
  return {
    ...encounter,
    currentTurn: encounter.getCurrentTurn(),
    upcoming: encounter.upcomingTurns(),
    combatOver: encounter.isCombatOver(),
  }
}

/** The party's live status, plus any partyMembers name that didn't resolve to a saved character. */
export function partyView(campaign: Campaign) {
  const { resolved, skipped } = resolvePartyCharacters(campaign.partyMembers)
  return { roster: resolved.map(({ character }) => characterSummary(character)), skipped }
}

/**
 * get_campaign's views. brief is what a session needs; full is the whole record with the log cut
 * to its last `limit` entries unless `fullLog`. `withSecrets: false` drops unrevealed secrets, for
 * a view a player might see (a resource attached in the client).
 */
export function campaignView(
  campaign: Campaign,
  options: { detail?: "brief" | "full"; limit?: number; fullLog?: boolean; withSecrets?: boolean } = {},
) {
  const { detail = "brief", limit = 20, fullLog = false, withSecrets = true } = options
  const { roster, skipped } = partyView(campaign)
  const partySkipped = skipped.length > 0 ? { partySkipped: skipped } : {}
  // Strip secrets from a copy rather than rebuilding, so the default views keep their key order.
  const hide = <T extends object>(view: T, key: string) => {
    if (withSecrets) return view
    const { [key]: _hidden, ...rest } = view as Record<string, unknown>
    return rest
  }
  if (detail === "brief") return hide({ ...campaignBrief(campaign, roster), ...partySkipped }, "unrevealedSecrets")
  const fullJSON = campaign.toJSON()
  return hide(
    {
      ...fullJSON,
      log: fullLog ? fullJSON.log : fullJSON.log?.slice(-limit),
      logTotalCount: campaign.log.length,
      partyRoster: roster,
      ...partySkipped,
    },
    "secrets",
  )
}
