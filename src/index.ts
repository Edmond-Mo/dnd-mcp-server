#!/usr/bin/env node
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import { CompanionDispatchSession } from "./companionDispatch.js"
import { conversationOptionsSchema, sceneBlockSchema } from "./conversation.js"
import { type Campaign, DEFAULT_MCGUFFIN_CHANCE, campaignConstraints, wanderersFor } from "./campaign.js"
import { ADVANCE_UNTIL_TARGETS, HARPTOS_FESTIVALS, HARPTOS_MONTHS, worldClockView } from "./calendar.js"
import {
  MAP_PIN_KINDS,
  MAP_SCOPES,
  MAP_THEMES,
  PIN_DISCOVERY_STATES,
  ROUTE_KINDS,
  removeAtlasMap,
  removeAtlasPin,
  removeAtlasRoute,
  upsertAtlasMap,
  upsertAtlasPin,
  upsertAtlasRoute,
} from "./atlas.js"
import { buildAtlasPayload, listAvailableMapImages, loadMapBackgroundImage, travelPartyTo } from "./atlasService.js"
import { buildPartySheetPayload, listCharacterPortraits, loadCharacterPortrait, setCharacterPortrait } from "./partySheet.js"
import { applyPartyLoadoutActions, equipPartyItem, transferPartyItem } from "./partyInventory.js"
import { contentTopics } from "./topics.js"

/** The content topic ids, for the session-zero tool descriptions. */
const TOPIC_IDS = contentTopics().map(t => t.id).join(", ")
import { findSeedPreview, randomCampaignSeeds, seedPicks, type SeedPreview } from "./campaignSeed.js"
import {
  exists as campaignExists,
  load as loadCampaign,
  loadNamed as loadCampaignNamed,
  save as saveCampaign,
  deleteNamed as deleteCampaignNamed,
  isActive as isActiveCampaign,
  logRuling,
  list as listCampaignsStore,
  startCampaign,
  switchCampaign,
} from "./campaignStore.js"
import { ALIGNMENT_PRESETS, Character, characterSummary, hasSkill, validateExpertise } from "./character.js"
import { addSheetSpell, syncSpellSlots } from "./spellcasting.js"
import { buyItem, sellItem } from "./shop.js"
import { addItemFromCatalog, withArmorRefresh, buildCharacterFromSRD, classFeatureProgressionsAtLevel, levelUpTo, resolveLevelUp, resolveHitDieSize, setWeaponMasteries } from "./characterBuilder.js"
import { exists, loadOrThrow, save, deleteCharacter, listCharacters } from "./characterStore.js"
import {
  roll4d6DropLowest,
  rollCheck,
  rollD20,
  rollDamage,
  rollNotation,
  DEFAULT_CHAOS,
  ORACLE_ODDS,
} from "./dice.js"
import { askOracle, oracleCandidates } from "./oracle.js"
import { Encounter, suggestEncounterDifficulty } from "./encounter.js"
import {
  applyDamage,
  castSpell,
  changeCondition,
  checkFightCombatants,
  endEncounterNotes,
  healTarget,
  lootAllCombatants,
  assertOwnTurn,
  attackOnTurn,
  checkTurnCost,
  loadEncounterSnapshot,
  encounterAttack,
  withSavedEncounter,
  adjustHpInEncounter,
  depositLoot,
  lootCombatant,
  toggleConditionInEncounter,
  assertNotInEncounter,
  assertMonsterNotInEncounter,
  depositHoard,
  endEncounterRewards,
  isPartyDefeated,
  PARTY_DEFEATED_GUIDANCE,
  endEncounterLogText,
  endTurn,
  initiativeModifier,
  markDefeatedNPCs,
  partyCombatantFilter,
  startEncounter,
  syncEncounterCombatant,
  weaponAttack,
  targetCreatureType,
  buildBattleMapAppPayload,
  clearSustainedSpellEffect,
  expireTemporaryEffects,
  generateEncounterMap,
  loadLastEncounterRecap,
  moveTokenInEncounter,
  revealCombatantIntel,
  saveLastEncounterRecap,
  updateEncounterAoe,
  updateEncounterFog,
  updateEncounterMapObject,
} from "./encounterService.js"
import { campaignView, characterView, encounterView, partyView } from "./views.js"
import {
  expandCombatantsWithParty,
  assertCanRest,
  partyLongRest,
  partyShortRest,
  resolvePartyCharacters,
  campaignParty,
  averagePartyLevel,
  generateCompanion,
  resolvePartyLevels,
  awardXP,
  payQuestXP,
} from "./party.js"
import { generateEquipmentLoot, generateHoard, generateMagicItemLoot, HOARD_SIZES, inventoryName, lootCreature, trinketPicks, valuablePicks, type CreatureLoot } from "./loot.js"
import { addMcGuffinToCampaign, generateMcGuffin, homebrewArtifacts, mcguffinLine, recordPicks } from "./mcguffin.js"
import { loadRecentPicks, rememberPicks, saveRecentPicks, section, withSection } from "./recentPicks.js"
import { CAMPAIGN_TONES } from "./campaignTone.js"
import {
  findCondition,
  findMonsterExact,
  validateShopStock,
} from "./srd.js"
import { ALWAYS_LOAD, toolAnnotations } from "./toolMeta.js"
import { LORE_KINDS, SRD_CATEGORIES, loreFind, loreList, srdList, srdLookup } from "./catalog.js"
import { HOMEBREW_KINDS, type HomebrewKind, addHomebrew, armorInput, backgroundInput, featInput, glossaryInput, hazardInput, isCharacterKind, itemInput, monsterInput, removeHomebrew, speciesInput, spellInput, subclassInput, trapInput, weaponInput } from "./homebrew.js"
import { attackLine, checkLine, conditionsText, d20Text, damageText, deathSaveLine, encounterCheckLine, hoardLine, hpText, lootAllLine, lootLine, oracleLine, rollText, turnLine } from "./summary.js"
import { assertWanderers, npcPicks, rollEncounter, rollNPC } from "./randomTables.js"
import { TEMPOS, afterFight, encounterClockView, newClock } from "./encounterClock.js"
import { encounterCheckPicks, runEncounterCheck, withoutPicks } from "./threats.js"

/** The standard tool result: one text block holding the value as JSON. */
function json(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] }
}

/** Load the active campaign, apply fn, save it (not if fn throws), and return fn's result. */
function withCampaign<T>(fn: (campaign: Campaign) => T): T {
  const campaign = loadCampaign()
  const result = fn(campaign)
  saveCampaign(campaign)
  return result
}

/** upsert_*'s remove: true takes the name alone, so a stray field can't look like an update that was ignored. */
function assertRemoveOnly(fields: Record<string, unknown>): void {
  const extra = Object.keys(fields).filter(key => fields[key] !== undefined)
  if (extra.length > 0) throw new Error(`remove: true takes only the name; drop ${extra.join(", ")}.`)
}

/** A result for a roll or state change: a readable line to show the player (see summary.ts), then the full JSON. */
function reply(line: string, value: unknown) {
  return { content: [{ type: "text" as const, text: line }, ...json(value).content] }
}

/** The turn-order line for an encounter's current state. */
function turnSummary(encounter: Encounter): string {
  return turnLine({
    round: encounter.round,
    current: encounter.getCurrentTurn(),
    upcoming: encounter.upcomingTurns().map(u => u.combatant),
    combatOver: encounter.isCombatOver(),
    partyDefeated: isPartyDefeated(encounter),
  })
}

/** The repo (or installed package) root, where dm-persona.md, the skills and ui/ live. */
const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")

// Re-read from disk at the start of every tool call and re-saved after any call that changed it (see the registerTool wrapper).
let currentEncounter: Encounter | null = null

/** Saves a character, then copies its hp/max hp/AC/conditions into the active fight (a no-op outside one). Every character_* tool saves through this. */
function saveAndSync(character: Character): void {
  save(character)
  syncEncounterCombatant(currentEncounter, character)
}

const server = new McpServer(
  {
    name: "dnd-mcp",
    version: "0.1.0",
  },
  {
    instructions: [
      "You are the Dungeon Master of a live D&D 5e campaign for a human player, using these tools for every mechanic and every fact about the campaign.",
      "",
      "SESSION START: before anything else -- narrating, answering, any other tool -- call get_campaign. If stakes is null, run session zero " +
        "first: set_campaign (it asks the player directly where the client supports it). If lastSessionRecap is set, open with a short " +
        "\"previously on\" from it and honor continuity (sceneAnchor, voiceNotes, relationships, openPromises) when present. For the full DM persona and style guide, use the dm prompt (the /dm skill in Claude Code).",
      "",
      "PACING: this is a turn-based conversation, not a story written in one pass. After narrating a scene, an NPC's lines, or the outcome of " +
        "one action, stop and wait for the player. In combat, stop at every turn of a character the player controls; monster and NPC turns may " +
        "resolve back to back until the next player decision. Never decide what the player's character does, says or feels. Log events " +
        "(add_log_entry, upsert_quest, ...) after the player's choice is known, not before.",
      "",
      "DICE: every random or mechanical outcome comes from a tool, never from you. Combat and oracle tools return a spoiler-free player summary line first " +
        "(hiding unlearned enemy AC, exact enemy HP, enemy attack/save modifiers, hidden monster dice, and unrevealed secrets) while keeping full DM numbers in the JSON: " +
        "narrate each beat FIRST, then place its player-safe summary line as a subtle inline blockquote immediately beneath the paragraph it resolved " +
        "(> 🎲 *<short event tag> · ...* for ALL visible rolls — checks, saves, attacks, spells, AND `oracle` rolls — and > 🗝️ *Secret uncovered: ...* for revealed secrets; never at the top and never lumped together at the " +
        "bottom; phrase `oracle` questions in player-safe terms without leaking unlearned NPC names or DM secrets). Never leak enemy AC, exact enemy HP fractions, enemy attack/save " +
        "modifiers, enemy damage dice, or monster stat-block traits in chat—always use qualitative enemy wound states (Healthy / Wounded / " +
        "Bloodied / Critical / Down) while showing exact rolls, AC, and HP for party members. Omit dice callouts on beats with no rolls or secrets, and " +
        "never print Harptos date/time stamps in chat turns (the side panel already displays the live clock).",
      "",
      "TOOLS: Combat -- start_encounter (fromCheck: true runs the last encounter_check fight; pass visibleGear for notable observable enemy armor/weapons on ad-hoc foes), then immediately infer kind/size/theme from the scene and call encounter_generate_map yourself so the player's Battle Map opens ready to play (never ask the player to pick a map; use encounter_move_token / encounter_aoe / encounter_map_object / encounter_fog as the fight unfolds, and encounter_reveal_intel when a player succeeds on a Study check or feature like Know Your Enemy to unlock enemy AC, speed, defenses, traits, or notes on the Battle Map), then encounter_attack for each attack (it reads AC, rolls, and applies damage), cast_spell for a character's spell (slots, concentration, saves), add_condition / remove_condition for SRD conditions AND active combat buffs/debuffs (Bless, Shield of Faith, Dodging, Bane, Hex, Vexed, Sapped, etc., with roundsRemaining), next_turn to " +
        "advance, get_encounter for state; a downed hero's turn is character_death_save; loot_creature target: \"all\" searches the bodies; end_encounter awards XP (its chaosDelta and logText replace set_campaign chaos and add_log_entry calls). award_xp pays XP for wins that " +
        "weren't fights (a bypassed fight, a milestone, a hard social win). apply_damage, heal, add_condition and remove_condition take a combatant or a saved character, in a fight or not. Characters -- character_* " +
        "for checks, saves, rests, items, and character_alignment for each character's dynamic 2-axis Law/Chaos × Good/Evil compass (seeded from initial sentiments and shifted on meaningful moral/ethical deeds, feeding naturally into companion reactions and private bonds); level_up_character when a reply says readyToLevel. Campaign memory -- " +
        "upsert_quest, upsert_npc (give NPCs a motive) and upsert_location (remove: true deletes); add_log_entry; add_secret/reveal_secret for truths the party hasn't " +
        "found; set_time / advance_time track the Forgotten Realms Calendar of Harptos (year DR, month/festival, day, hour, season, weather; party rests auto-advance when set); upsert_map / upsert_map_pin / upsert_map_route / travel_to / get_world_map manage pointcrawl world/region/local/dungeon exploration maps with optional custom map art in campaigns/<slug>/maps/ and auto-advance Harptos time on travel; close_session when the player stops or says \"checkpoint\" (update NPCs/quests/locations/secrets first, then pass recap, summary, sceneAnchor, voiceNotes, relationships, openPromises, and optional chaosDelta so a new conversation resumes seamlessly); set_campaign for session zero (stakes, lines, veils, setting) and pacing. Rules -- srd_lookup/srd_list. Story material -- lore_list/lore_find; roll_npc for a stranger and roll_encounter for a fight, instead of inventing them; generate_companion makes a party companion (fromNpc for a campaign NPC joining); encounter_check (pass type or location only when the place calls for something other than the campaign's wanderers) at each travel watch, exploration turn or rest decides whether a wandering encounter happens. A yes/no " +
        "question about the world that no rule answers -- oracle, instead of choosing yourself; set_campaign chaos at scene ends (+1 if the " +
        "party lost control, -1 if they held it; chaos affects only the oracle).",
      "",
      "STYLE: write dialogue the way people actually talk: short, practical, saying less than they know. State the point directly, and never " +
        "have a character tell the listener what they already know. Give each NPC their own voice, and weave non-companion NPC speech into natural " +
        "prose with action beats (reserve `**Name:**` script prefixes strictly for active party companions, never for NPCs). Never call an NPC by " +
        "their proper name in narration or dialogue until the player character actually learns it (via introduction, overhearing, or prior " +
        "knowledge); until then, refer to them by observable appearance or role and record them with upsert_npc nameKnown: false and alias. Never " +
        "use narration, an NPC, or a companion (including on session-start or checkpoint-resume turns) to present an explicit or disguised imperative " +
        "A-or-B / X-or-Y choice menu (e.g. 'Talk to her, or say the word'); end on a concrete moment and let the player decide freely.",
      "",
      "COMPANION ISOLATION (ANTIGRAVITY PERSISTENT SUBAGENTS): To prevent DM omniscience and secret-leakage, voice party companions through " +
      "their own isolated subagents instead of playing them inside the DM's context window. At session start (right after get_campaign), define a " +
      "`companion` subagent once via define_subagent (EnableWriteTools: false, EnableMCPTools: false, EnableSubagentTools: false) with the full, " +
      "unabridged no-tools & anti-slop prompt from dm-persona.md, then launch ONE persistent subagent per active companion via invoke_subagent with " +
      "TypeName: \"companion\" and Model: \"Gemini Helium (High)\", seeded ONLY with their own character sheet (get_character), persona + private " +
      "directional bonds + subjective journal (never another companion's bonds or journal), fellow party members traveling with them, publicly known " +
      "premise, and current visible scene (ZERO DM secrets, ZERO unlearned NPC names, ZERO hidden motives/stat blocks). During play, skip " +
      "companion_dispatch_probe/conversation_* boilerplate and message only relevant companions via send_message using SEQUENTIAL RELAY when two " +
      "react (Speaker 1 first, then pass Speaker 1's exact spoken line and visible action into Speaker 2's update, never blind parallel, with at most " +
      "1 optional cross-talk bounce if Speaker 2 directly challenges Speaker 1; emit NO placeholder text like 'Waiting for...' while awaiting " +
      "subagent replies). When a companion proposes a consequential [INTENT] or drops a pointed banter/disagreement beat outside combat, pause " +
      "mid-turn with `ask_question` in ONE ATOMIC RESPONSE containing BOTH the visible narration up to the pause point (player action outcome, NPC " +
      "reply, companion line/starting move) AND the `ask_question` tool call together (never empty text, and never narration without the tool call). " +
      "Put a brief 1-sentence anchor in `question`, and ALWAYS use ONLY these 2 universal floor options: `(Recommended) Let it play out` and " +
      "`Jump in (hand turn to me)` (NEVER named companion director buttons like `Let Milo go next` or invented story decisions; let companion " +
      "subagents decide organically who cuts in or stays `[SILENT]` when the player lets it play out, while the UI's Other box captures live " +
      "in-character jump-ins; cap at 2 pauses/turn). After the player answers, continue from the pause point without repeating the opening narration, " +
      "relaying any Other jump-in back to the companion subagent(s) via send_message before resolving and finishing the turn. Always include a brief catch-up of what fellow companions in " +
      "earshot publicly said/did since this companion's last message (and in combat, what teammates just did on their turns), strictly obeying DM " +
      "quarantine (only witnessed public facts, qualitative enemy wounds, never unrolled hints or off-screen events). Resolve any companion " +
      "[INTENT] through normal MCP mechanics tools, silently persist any companion [BOND_SHIFT] via character_set_persona (bonds) without printing " +
      "it to the player, never invent player actions, and at checkpoint/close_session ask each companion subagent for a 3-5 bullet first-person " +
      "private journal plus their current directional bonds toward each party member and save both via character_set_persona (journal, bonds) so " +
      "they resume next session with their own private perspective and feelings. Only fall back to direct DM roleplay if subagent spawning errors " +
      "out; external headless harnesses (e.g. Claude Code's scripts/play.ts) continue using companion_dispatch_probe / conversation_begin / " +
      "companion_dispatch_prepare / complete.",
    ].join("\n"),
  },
)

// Every registration below gets its annotations (and always-load hint) from toolMeta's naming
// rules, so no call site repeats them, and saves the encounter after any call that changed it
// (even one that threw part-way, so a partial change isn't lost on restart).
const registerToolRaw = server.registerTool.bind(server)
/** Tools that hold an elicitation form open for minutes and never touch the encounter: queuing them would block every other call meanwhile. */
const NO_ENCOUNTER_QUEUE = new Set([
  "set_campaign",
  "lore_seed_choices",
  "get_party_sheet",
  "ui_get_party_sheet",
  "ui_get_character_portrait",
  "ui_list_character_portraits",
  "ui_set_character_portrait",
  "get_world_map",
  "ui_get_world_map",
  "ui_get_map_image",
])
server.registerTool = ((name: string, config: Record<string, unknown>, handler: (...args: unknown[]) => unknown) =>
  registerToolRaw(
    name,
    {
      ...config,
      annotations: { title: config.title as string | undefined, ...toolAnnotations(name) },
      _meta: {
        ...(config._meta as Record<string, unknown> | undefined),
        ...(ALWAYS_LOAD.has(name) ? { "anthropic/alwaysLoad": true } : {}),
      },
    },
    ((...args: unknown[]) =>
      NO_ENCOUNTER_QUEUE.has(name) ? handler(...args) : withSavedEncounter(
        encounter => (currentEncounter = encounter),
        () => currentEncounter,
        () => handler(...args),
      )) as never,
  )) as typeof server.registerTool

/* -- Encounter view (MCP Apps): an interactive initiative tracker in clients that render apps -- */

const ENCOUNTER_VIEW_URI = "ui://dnd/encounter"
const MCP_APP_MIME = "text/html;profile=mcp-app"
/** Primary read tool exposes the Battle Map side-pane entrypoint in Antigravity ("+" menu -> Battle Map). */
const ENCOUNTER_VIEW_PANE = {
  ui: { resourceUri: ENCOUNTER_VIEW_URI },
  "com.google.antigravity/ui": {
    entrypoints: [{ type: "aux_pane", title: "Battle Map" }],
  },
}
/** Tools only the view calls: hidden from the model by clients that support MCP Apps. */
const VIEW_ONLY = { ui: { resourceUri: ENCOUNTER_VIEW_URI, visibility: ["app"] } }

server.registerResource(
  "encounter-view",
  ENCOUNTER_VIEW_URI,
  {
    title: "Encounter tracker & battle map",
    description: "Live initiative order, HP, conditions, zones, and interactive 2D battle map for the current fight.",
    mimeType: MCP_APP_MIME,
  },
  async uri => ({
    contents: [{ uri: uri.href, mimeType: MCP_APP_MIME, text: fs.readFileSync(path.join(repoRoot, "ui/encounter.html"), "utf8") }],
  }),
)

/* -- Party Sheet view (MCP Apps): live auto-refreshing party grimoire & Harptos clock -- */

const PARTY_VIEW_URI = "ui://dnd/party"
/** Opens in Antigravity's side pane ("+" menu -> Party Sheet) and refreshes automatically as saves change. */
const PARTY_VIEW_PANE = {
  ui: { resourceUri: PARTY_VIEW_URI },
  "com.google.antigravity/ui": {
    entrypoints: [{ type: "aux_pane", title: "Party Sheet" }],
  },
}
const PARTY_VIEW_ONLY = { ui: { resourceUri: PARTY_VIEW_URI, visibility: ["app"] } }

server.registerResource(
  "party-view",
  PARTY_VIEW_URI,
  {
    title: "Party sheet & Harptos clock",
    description: "Live auto-refreshing D&D party character sheets, portraits, and Forgotten Realms Calendar of Harptos clock.",
    mimeType: MCP_APP_MIME,
  },
  async uri => ({
    contents: [{ uri: uri.href, mimeType: MCP_APP_MIME, text: fs.readFileSync(path.join(repoRoot, "ui/party.html"), "utf8") }],
  }),
)

/* -- Exploration Atlas view (MCP Apps): live pointcrawl world/local map with optional custom map art -- */

const ATLAS_VIEW_URI = "ui://dnd/atlas"
const ATLAS_VIEW_PANE = {
  ui: { resourceUri: ATLAS_VIEW_URI },
  "com.google.antigravity/ui": {
    entrypoints: [{ type: "aux_pane", title: "World Map" }],
  },
}
const ATLAS_VIEW_ONLY = { ui: { resourceUri: ATLAS_VIEW_URI, visibility: ["app"] } }

server.registerResource(
  "atlas-view",
  ATLAS_VIEW_URI,
  {
    title: "Exploration atlas & world map",
    description: "Interactive pointcrawl world/region/local/dungeon exploration map with optional custom map art, routes, discovery states, and live party marker.",
    mimeType: MCP_APP_MIME,
  },
  async uri => ({
    contents: [{ uri: uri.href, mimeType: MCP_APP_MIME, text: fs.readFileSync(path.join(repoRoot, "ui/atlas.html"), "utf8") }],
  }),
)

/* -- Read-only state and reference resources (dnd://): the same views the read tools return -- */

const JSON_MIME = "application/json"
const jsonContents = (uri: URL, data: unknown) => ({ contents: [{ uri: uri.href, mimeType: JSON_MIME, text: JSON.stringify(data, null, 2) }] })
/**
 * A path variable as text: decoded ("Ring%20of%20Protection"), and cut at any query string, since
 * this SDK's templates only match a {?query} when every parameter is present -- so templates here
 * are path-only and options come from the URI's own query (see queryInt).
 */
const templateVar = (value: string | string[] | undefined) => decodeURIComponent(String(Array.isArray(value) ? value[0] : value ?? "").split("?")[0])
const queryInt = (uri: URL, key: string) => {
  const value = uri.searchParams.get(key)
  return value === null ? undefined : Number.parseInt(value, 10)
}
const oneOf = <T extends string>(value: string, allowed: readonly T[], what: string): T => {
  if (!(allowed as readonly string[]).includes(value)) throw new Error(`Unknown ${what} "${value}". One of: ${allowed.join(", ")}.`)
  return value as T
}
const RULESETS = ["2014", "2024"] as const
const characterNames = () => listCharacters().characters.map(c => c.name)

server.registerResource("campaign", "dnd://campaign/current", {
  title: "Current campaign (brief)",
  description: "What a session needs: stakes, summary, last recap, active quests, NPCs, locations, party status, recent log. Secrets are in dnd://campaign/current/secrets.",
  mimeType: JSON_MIME,
}, async uri => jsonContents(uri, campaignView(loadCampaign(), { withSecrets: false })))

server.registerResource("campaign-secrets", "dnd://campaign/current/secrets", {
  title: "Current campaign: unrevealed secrets (DM only)",
  description: "Truths the party hasn't found yet. DM-only: don't attach this where the player can read it.",
  mimeType: JSON_MIME,
}, async uri => jsonContents(uri, { unrevealedSecrets: loadCampaign().secrets.filter(s => !s.revealed).map(s => s.text) }))

server.registerResource("campaign-full", "dnd://campaign/current/full", {
  title: "Current campaign (full record)",
  description: "Every quest, NPC and location in full, with the last 20 log entries. Secrets left out.",
  mimeType: JSON_MIME,
}, async uri => jsonContents(uri, campaignView(loadCampaign(), { detail: "full", withSecrets: false })))

server.registerResource("campaign-log", new ResourceTemplate("dnd://campaign/current/log/{count}", {
  list: undefined,
  complete: { count: () => ["20", "50", "all"] },
}), {
  title: "Current campaign log",
  description: "The most recent log entries: a number, or \"all\".",
  mimeType: JSON_MIME,
}, async (uri, { count }) => {
  const log = loadCampaign().log
  const wanted = templateVar(count)
  const n = wanted === "all" ? log.length : Number.parseInt(wanted, 10)
  if (!Number.isInteger(n) || n < 0) throw new Error(`Log count must be a number or "all", got "${wanted}".`)
  return jsonContents(uri, { entries: n === 0 ? [] : log.slice(-n), total: log.length })
})

server.registerResource("campaigns", "dnd://campaigns", {
  title: "Saved campaigns",
  description: "Every saved campaign's name and summary, marking the active one.",
  mimeType: JSON_MIME,
}, async uri => {
  const { campaigns, skipped } = listCampaignsStore()
  return jsonContents(uri, { campaigns, ...(skipped.length > 0 ? { skipped } : {}) })
})

server.registerResource("party", "dnd://party", {
  title: "The party",
  description: "Live status of every character in the active campaign's party.",
  mimeType: JSON_MIME,
}, async uri => {
  const { roster, skipped } = partyView(loadCampaign())
  return jsonContents(uri, { party: roster, ...(skipped.length > 0 ? { skipped } : {}) })
})

server.registerResource("characters", "dnd://characters", {
  title: "Saved characters",
  description: "A roster summary of every saved character.",
  mimeType: JSON_MIME,
}, async uri => {
  const { characters, skipped } = listCharacters()
  return jsonContents(uri, { characters: characters.map(characterSummary), ...(skipped.length > 0 ? { skipped } : {}) })
})

server.registerResource("character", new ResourceTemplate("dnd://character/{name}", {
  list: async () => ({ resources: characterNames().map(name => ({ uri: `dnd://character/${encodeURIComponent(name)}`, name })) }),
  complete: { name: value => characterNames().filter(n => n.toLowerCase().startsWith(value.toLowerCase())) },
}), {
  title: "Character sheet",
  description: "One saved character's full sheet with computed status (effective AC, speed, conditions).",
  mimeType: JSON_MIME,
}, async (uri, { name }) => jsonContents(uri, characterView(loadOrThrow(templateVar(name)))))

server.registerResource("encounter", "dnd://encounter/current", {
  title: "Current encounter",
  description: "Turn order, every combatant's HP, conditions and zone, whose turn it is and who's next.",
  mimeType: JSON_MIME,
}, async uri => {
  // The snapshot on disk: every tool call saves the encounter it changed, so this is the live fight.
  const encounter = loadEncounterSnapshot()
  if (!encounter) throw new Error("No encounter is active.")
  return jsonContents(uri, encounterView(encounter))
})

server.registerResource("srd-list", new ResourceTemplate("dnd://srd/{ruleset}/{category}", {
  list: undefined,
  complete: { ruleset: () => [...RULESETS], category: value => SRD_CATEGORIES.filter(c => c.startsWith(value)) },
}), {
  title: "SRD category listing",
  description: "Names in one SRD category, homebrew included. Paged: ?offset=N&limit=N (limit up to 500, default 100).",
  mimeType: JSON_MIME,
}, async (uri, { ruleset, category }) =>
  jsonContents(uri, srdList(oneOf(templateVar(category), SRD_CATEGORIES, "SRD category"), oneOf(templateVar(ruleset), RULESETS, "ruleset"), Math.min(queryInt(uri, "limit") ?? 100, 500), queryInt(uri, "offset") ?? 0)))

server.registerResource("srd-entry", new ResourceTemplate("dnd://srd/{ruleset}/{category}/{name}", {
  list: undefined,
  complete: { ruleset: () => [...RULESETS], category: value => SRD_CATEGORIES.filter(c => c.startsWith(value)) },
}), {
  title: "SRD entry",
  description: "One SRD entry by name; a monster is a compact stat block unless ?detail=full.",
  mimeType: JSON_MIME,
}, async (uri, { ruleset, category, name }) =>
  jsonContents(uri, srdLookup(oneOf(templateVar(category), SRD_CATEGORIES, "SRD category"), templateVar(name), oneOf(templateVar(ruleset), RULESETS, "ruleset"), uri.searchParams.get("detail") === "full" ? "full" : "brief")))

server.registerResource("lore-list", new ResourceTemplate("dnd://lore/{kind}", {
  list: undefined,
  complete: { kind: value => LORE_KINDS.filter(k => k.startsWith(value)) },
}), {
  title: "Lore library listing",
  description: "Names and one-line summaries in one part of the lore library. Paged: ?offset=N&limit=N (limit up to 100, default 20).",
  mimeType: JSON_MIME,
}, async (uri, { kind }) =>
  jsonContents(uri, loreList(oneOf(templateVar(kind), LORE_KINDS, "lore kind"), Math.min(queryInt(uri, "limit") ?? 20, 100), queryInt(uri, "offset") ?? 0)))

server.registerResource("lore-entry", new ResourceTemplate("dnd://lore/{kind}/{name}", {
  list: undefined,
  complete: { kind: value => LORE_KINDS.filter(k => k.startsWith(value)) },
}), {
  title: "Lore library entry",
  description: "One lore entry in full (a campaign seed without its DM secrets).",
  mimeType: JSON_MIME,
}, async (uri, { kind, name }) => jsonContents(uri, loreFind(oneOf(templateVar(kind), LORE_KINDS, "lore kind"), templateVar(name))))

/** The SDK's default 60 s request timeout is too short for a player filling in a form. */
const ELICIT_TIMEOUT_MS = 10 * 60_000

/**
 * Session zero through an MCP elicitation form, for clients that can show one. Returns null when
 * the client can't, the player declines, or the request fails -- the caller then asks in chat.
 */
async function askStakes(): Promise<{ stakes?: string; lines?: string[]; veils?: string[] } | null> {
  if (!server.server.getClientCapabilities()?.elicitation) return null
  try {
    const result = await server.server.elicitInput({
      message: "Session zero: how dark and dangerous should this campaign be, and is anything off the table?",
      requestedSchema: {
        type: "object",
        properties: {
          stakes: {
            type: "string",
            title: "Darkness and lethality",
            description: "Can characters die? How graphic should violence get? E.g. \"heroic, death is rare\" or \"grim, death is on the table\"",
          },
          lines: { type: "string", title: "Lines", description: `Content that must never appear (comma-separated). Common ones: ${contentTopics().map(t => t.label).join(", ")}` },
          veils: { type: "string", title: "Veils", description: "Content that can happen, but off-screen (comma-separated), from the same list or your own words" },
        },
        required: ["stakes"],
      },
    }, { timeout: ELICIT_TIMEOUT_MS })
    if (result.action !== "accept" || !result.content) return null
    const list = (value: unknown) =>
      typeof value === "string" ? value.split(",").map(item => item.trim()).filter(Boolean) : []
    return { stakes: String(result.content.stakes ?? ""), lines: list(result.content.lines), veils: list(result.content.veils) }
  } catch {
    return null
  }
}

/**
 * Lets the player pick one of `choices` through an MCP elicitation form, for clients that can show
 * one. Returns null when the client can't, the player declines, or the request fails -- the caller
 * then lists the choices in chat.
 */
async function askSeedChoice(choices: SeedPreview[]): Promise<SeedPreview | null> {
  if (!server.server.getClientCapabilities()?.elicitation) return null
  try {
    const result = await server.server.elicitInput({
      message: "Pick a premise for your new campaign:",
      requestedSchema: {
        type: "object",
        properties: {
          seed: {
            type: "string",
            title: "Campaign premise",
            oneOf: choices.map(c => ({ const: c.id, title: c.tone ? `${c.teaser} (${c.tone})` : c.teaser })),
          },
        },
        required: ["seed"],
      },
    }, { timeout: ELICIT_TIMEOUT_MS })
    if (result.action !== "accept") return null
    return choices.find(c => c.id === result.content?.seed) ?? null
  } catch {
    return null
  }
}

// Scoped to this stdio connection; these tools never mutate saved game state.
const companionDispatch = new CompanionDispatchSession()

server.registerTool("conversation_begin", {
  title: "Plan the next conversational scene",
  description: "Begin one short response to the player's latest message. Select up to two relevantCompanions in supplied relevance order; addressedTo takes precedence. Empty relevance means silence. Rules questions and unresolved player actions select none. Combat selects only the active encounter's current actor. recentExchange must contain only public lines all selected companions heard. Replaces the prior scene and invalidates outstanding dispatch. Use delivery:dm only after the player chose direct-DM fallback, with fallbackConfirmed:true. Do not begin another scene to bypass the speaking budget before player input (except replanning after resolving their action). Pass scene and task (and visibleTargets) to get the first speaker's dispatch packet in the same call, as companion_dispatch_prepare returns it.",
  inputSchema: conversationOptionsSchema.omit({ actingCharacter: true }).extend({
    scene: z.string().min(1).max(12000).optional().describe("With task: also prepare the first selected speaker's packet, as companion_dispatch_prepare would (facts that companion knows, never secrets)"),
    task: z.string().min(1).max(2000).optional(),
    visibleTargets: z.array(z.string().min(1).max(200)).max(100).default([]),
  }),
}, async ({ scene, task, visibleTargets, ...options }) => {
  if ((scene === undefined) !== (task === undefined)) throw new Error("Pass scene and task together to prepare the first packet, or neither.")
  const roster = options.mode === "rules" ? [] : resolvePartyCharacters(loadCampaign().partyMembers).resolved.map(member => member.character)
  const actingCharacter = options.mode === "combat" ? (assertEncounterActive(currentEncounter), currentEncounter.getCurrentTurn().name) : undefined
  const first = scene !== undefined && task !== undefined ? { scene, task, visibleTargets } : undefined
  return json(companionDispatch.beginWithPacket(roster, { ...options, actingCharacter }, first))
})

server.registerTool("conversation_record_line", {
  title: "Record a companion line in confirmed direct-DM fallback",
  description: "Only for a conversation planned with delivery:dm after the player chose that fallback. Records the next selected companion's public line (empty string means silence), preserving order and the two-speaker budget. Cannot substitute for an agent response in agent mode.",
  inputSchema: z.object({ turnId: z.string().uuid(), name: z.string(), dialogue: z.string().max(2000) }).strict(),
}, async ({ turnId, name, dialogue }) => json(companionDispatch.recordDirectDialogue(turnId, name, dialogue)))

server.registerTool("conversation_render", {
  title: "Render the scene and return control to the player",
  description: "Render ordered narration (clean prose, no DM prefix), accepted companion lines, optional rules, an optional final prompt, and any mechanics blocks (automatically placed at the bottom in a subtle styled blockquote footer below `---`, with 🎲 for rolls and 🗝️ for revealed secrets; omit Harptos timestamps). Companion blocks reference a speaker; their accepted dialogue is inserted unchanged, never private intent/rationale. Include every nonempty accepted line once, in order. Mechanics text MUST reflect actual tool results; sourceTool is host-reported provenance, not independent verification. Use second-person narration without inventing player choices. A natural pause needs no prompt, and never use a closing line or prompt block to hand the player an A-or-B choice menu. Display the markdown, then stop for the player's message. Closes the scene.",
  inputSchema: z.object({ turnId: z.string().uuid(), blocks: z.array(sceneBlockSchema).min(1).max(12) }).strict(),
}, async ({ turnId, blocks }) => json(companionDispatch.renderConversation(turnId, blocks)))

server.registerTool("companion_dispatch_probe", {
  title: "Prepare a host agent capability probe",
  description: "Begin/reset this session's companion dispatch check. Returns a synthetic packet; the HOST must invoke a fresh isolated agent with NO tools and complete it via companion_dispatch_complete. This tool does not launch agents. Run after get_campaign on each host session/reconnect/campaign switch. No campaign or character saves are changed.",
  inputSchema: z.object({}).strict(),
}, async () => json(companionDispatch.probe()))

server.registerTool("companion_dispatch_prepare", {
  title: "Prepare a companion's decision",
  description: "After a successful host probe and conversation_begin, prepare the next selected companion's decision. The packet automatically includes recent public dialogue and earlier accepted companion lines. Supply ONLY facts this companion knows and visible target names, never campaign secrets. Rejects player characters and companions without a voice. Dispatch the returned packet in fresh context with no tools; it expires after 60 seconds. Only one request may be pending.",
  inputSchema: z.object({
    name: z.string(), scene: z.string().min(1).max(12000), task: z.string().min(1).max(2000),
    visibleTargets: z.array(z.string().min(1).max(200)).max(100).default([]),
  }).strict(),
}, async ({ name, scene, task, visibleTargets }) => {
  const campaign = loadCampaign()
  const character = loadOrThrow(name)
  if (!campaign.hasPartyMember(character.name)) {
    throw new Error(`"${character.name}" is not in the active party.`)
  }
  return json(companionDispatch.prepare(character, scene, task, visibleTargets))
})

server.registerTool("companion_dispatch_complete", {
  title: "Validate a host agent result or report dispatch failure",
  description: "Consume a pending request exactly once. Before submitting, review the dialogue for player agency, hidden knowledge and invented outcomes; accepted dialogue enters the next speaker's public context. Supply the agent's response exactly as it returned it, or failure with the actual unavailable/timeout/error reason. Validates structure and identity, NOT proof of execution or natural-language legality. Only submit a response from an isolated, tool-free agent you actually launched; the DM must re-check current state and player agency before resolving anything. Invalid replies require an explicit fallback choice. render: true with blocks also renders the scene, as conversation_render would, once no other speaker is left.",
  inputSchema: z.object({
    requestId: z.string().uuid(), response: z.unknown().optional(),
    failure: z.string().trim().min(1).optional(),
    render: z.literal(true).optional().describe("Also render the scene (as conversation_render) when the reply is accepted and no other speaker is left"),
    blocks: z.array(sceneBlockSchema).min(1).max(12).optional().describe("With render: the scene blocks, as conversation_render takes them"),
  }).strict(),
}, async ({ requestId, response, failure, render, blocks }) => {
  if (!!render !== (blocks !== undefined)) throw new Error("Pass render: true and blocks together, or neither.")
  if (failure) return json(companionDispatch.fail(requestId, failure))
  return json(render ? companionDispatch.completeAndRender(requestId, response, blocks) : companionDispatch.complete(requestId, response))
})

server.registerTool(
  "roll",
  {
    title: "Roll dice",
    description:
      'Roll dice using standard notation, e.g. "2d6+3", "1d20", "4d8-1". For damage, critical doubles the dice and vulnerable/resistant double or halve the total.',
    inputSchema: z.object({
      notation: z.string().describe('Dice notation, e.g. "2d6+3"'),
      critical: z.boolean().default(false).describe("Damage from a critical hit: roll the dice twice"),
      vulnerable: z.boolean().default(false).describe("Damage against a vulnerable target: double it"),
      resistant: z.boolean().default(false).describe("Damage against a resistant target: halve it"),
    }).strict(),
  },
  async ({ notation, critical, vulnerable, resistant }) => {
    if (critical || vulnerable || resistant) {
      const damage = rollDamage(notation, critical, vulnerable, resistant)
      return reply(`Damage: ${damageText(damage)}`, damage)
    }
    const result = rollNotation(notation)
    return reply(rollText(result), result)
  },
)

/** Turn-order escape hatches shared by the attack tools (see encounterService's checkTurnCost). */
const turnRuleSchema = {
  asReaction: z.boolean().optional().describe("In a fight: this attack is the attacker's reaction (e.g. an opportunity attack), allowed off its turn, once per round"),
  dmOverride: z.string().trim().min(3).optional().describe('In a fight: skip the turn-order check for an attack the rules allow some other way (e.g. "legendary action", "readied action"); logged as a DM ruling'),
}

const advantageSchema = {
  advantage: z.boolean().default(false).describe("Roll twice and keep the higher"),
  disadvantage: z.boolean().default(false).describe("Roll twice and keep the lower"),
}
const rollModifierSchema = {
  modifier: z.number().int().min(-10).max(20).default(0).describe("Flat modifier to add to the roll"),
  ...advantageSchema,
}

server.registerTool(
  "roll_check",
  {
    title: "Roll a d20 check",
    description:
      "Roll a d20 (with modifier and advantage/disadvantage) for an ability check, saving throw, or attack, and compare it against a DC/AC when one is given.",
    inputSchema: z.object({
      dc: z.number().int().min(1).max(40).optional().describe("Target Difficulty Class or Armor Class; omit for a bare d20 roll"),
      ...rollModifierSchema,
    }).strict(),
  },
  async ({ dc, modifier, advantage, disadvantage }) => {
    if (dc === undefined) {
      const roll = rollD20({ modifier, advantage, disadvantage })
      return reply(d20Text(roll), roll)
    }
    const result = rollCheck(dc, { modifier, advantage, disadvantage })
    return reply(checkLine("Check", result), result)
  },
)

server.registerTool(
  "oracle",
  {
    title: "Ask the oracle a yes/no question",
    description:
      "Let the dice answer a yes/no question about the world that no rule covers (\"Is the guard asleep?\", \"Does the merchant have it?\") " +
      "instead of deciding it yourself. By default the dice pick the likelihood too (odds \"roll\"); pass roll_leaning_yes or roll_leaning_no " +
        "when the fiction clearly favors one side, or a fixed likelihood only when something established settles it. Phrase the question so yes is the interesting answer. " +
      "Six answers: \"yes, and\" (better than hoped), yes, \"yes, but\" (yes, at a cost or with a catch), \"no, but\" (a consolation), " +
      "no, \"no, and\" (worse than feared -- it comes with a price; use the most obvious consequence first). Sometimes (chaos% of rolls, " +
      "see set_campaign chaos) a random event fires too: it names a real NPC, quest, location or secret from the campaign plus a two-word " +
      "spark -- follow its guidance, read the spark loosely, only hint at a secret, and never close a quest because of it. The oracle never " +
      "changes the campaign: once an event is canon, pass its logLine to add_log_entry. Never reroll a result you dislike -- ask a narrower " +
      "follow-up instead. Don't use it for anything a character's own roll decides.",
    inputSchema: z.object({
      question: z.string().describe("The yes/no question, as you'd ask it"),
      likelihood: z.enum(ORACLE_ODDS).default("roll").describe("How likely yes is: \"roll\" (the dice decide), a lean, or a fixed likelihood"),
    }).strict(),
  },
  async ({ question, likelihood }) => {
    const campaign = campaignExists() ? loadCampaign() : null
    const result = askOracle(likelihood, campaign?.chaos ?? DEFAULT_CHAOS, campaign ? oracleCandidates(campaign) : undefined)
    return reply(oracleLine(question, result), { question, ...result })
  },
)

server.registerTool(
  "ability_score_generator",
  {
    title: "Roll a set of ability scores",
    description:
      "Roll six ability scores for a D&D character the standard way (4d6 drop lowest, each), in rolled order, for the player to assign to STR/DEX/CON/INT/WIS/CHA.",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    const rolls = Array.from({ length: 6 }, () => roll4d6DropLowest())
    return reply(`Ability scores (4d6 drop lowest): ${rolls.map(r => r.total).join(", ")}`, { scores: rolls.map(r => r.total), rolls })
  },
)

/* -- Character Management Tooling -- */

const abilityScoresSchema = z.object({
  str: z.number().int().min(1).max(30).describe("Strength score"),
  dex: z.number().int().min(1).max(30).describe("Dexterity score"),
  con: z.number().int().min(1).max(30).describe("Constitution score"),
  int: z.number().int().min(1).max(30).describe("Intelligence score"),
  wis: z.number().int().min(1).max(30).describe("Wisdom score"),
  cha: z.number().int().min(1).max(30).describe("Charisma score"),
})

server.registerTool(
  "create_character",
  {
    title: "Create a new character",
    description:
      "Create a new character with a name, ability scores, and hit points. Rarely the right tool: it builds a bare sheet with no class, species, gear or proficiencies; prefer create_character_from_srd for a player character, and generate_companion for a companion. " +
      "It is the right tool for an NPC who matters and may drop in a fight (an escort, a witness): with a sheet, start_encounter gives them death saves at 0 HP instead of treating them as a downed monster.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      abilityScores: abilityScoresSchema
        .describe("Ability scores for the character"),
      maxHP: z.number().int().min(1).max(999).describe("Maximum hit points"),
      ac: z.number().int().min(1).max(30).describe("Armor Class"),
      isPlayerCharacter: z
        .boolean()
        .default(false)
        .describe("True for the human player's own character, false for a companion/NPC-turned-character."),
    }).strict(),
  },
  async ({ name, abilityScores, maxHP, ac, isPlayerCharacter }) => {
    if (!exists(name)) {
      const character = new Character({ name, abilityScores, maxHP, ac, isPlayerCharacter })
      saveAndSync(character)
      return {
        content: [
          { type: "text", text: `Character "${name}" created and saved.` },
        ],
      }
    }

    throw new Error(`Character "${name}" already exists. Use a different name.`)
  },
)

const abilitySchema = z
  .enum(["str", "dex", "con", "int", "wis", "cha"])
  .describe("Which ability score to use")

const abilityIncreaseSchema = z
  .object({
    str: z.number().int().optional(),
    dex: z.number().int().optional(),
    con: z.number().int().optional(),
    int: z.number().int().optional(),
    wis: z.number().int().optional(),
    cha: z.number().int().optional(),
  })
  .describe(
    "The chosen split of the background's ability score increase, e.g. { int: 2, wis: 1 } or { int: 1, wis: 1, cha: 1 } -- must total +3 across abilities the background allows.",
  )

server.registerTool(
  "create_character_from_srd",
  {
    title: "Create a character from SRD 2024 data",
    description:
      "Create a new character from real 2024 SRD species/class/background data -- ability score increase, hit points, and armor class are derived rather than freeform. " +
      "level (default 1) starts them higher, e.g. at a campaign seed's levelRange: each level is applied as level_up_character would (average hit points), with subclass and feats chosen here. " +
      "Nothing is guessed: if a level needs a choice that wasn't given, the call fails listing every open choice -- ask the player, then call again.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      species: z.string().describe('SRD species name, e.g. "Elf"'),
      class: z.string().describe('SRD base class name, e.g. "Fighter"'),
      background: z.string().describe('SRD background name, e.g. "Acolyte"'),
      abilityScores: abilityScoresSchema
        .describe("Base ability scores, before the background's increase is applied"),
      abilityScoreIncrease: abilityIncreaseSchema,
      armor: z
        .string()
        .optional()
        .describe('SRD 2024 armor name, e.g. "Leather Armor". Omit to wear the class kit\'s armor (unequip it afterwards to go unarmored).'),
      shield: z.boolean().optional().describe("Whether a shield is equipped; omit to carry the class kit's shield, if it has one"),
      skillProficiencies: z
        .array(z.string())
        .describe(
          "Skill names chosen from the class's eligible list (see srd_lookup class) -- must match its required count exactly, e.g. Fighter needs 2.",
        ),
      toolProficiencies: z
        .array(z.string())
        .default([])
        .describe("Chosen tool proficiencies (informational, not validated)"),
      backgroundToolChoice: z
        .string()
        .optional()
        .describe('Required when the background says "Choose one kind of ..." (Soldier, and some homebrew): the tool picked, e.g. "Dice Set", "Weaver\'s Tools", "Lute". It becomes the proficiency and replaces the "(same as above)" item in the gear.'),
      expertise: z
        .array(z.string())
        .default([])
        .describe("Skills given Expertise at level 1 (a Rogue picks 2, e.g. Stealth and Sleight of Hand) -- each must be one of the character's skill proficiencies."),
      classEquipmentChoice: z
        .string()
        .describe('Letter chosen from the class\'s Starting Equipment options, e.g. "A"'),
      backgroundEquipmentChoice: z
        .string()
        .describe('Letter chosen from the background\'s Equipment options, e.g. "A"'),
      isPlayerCharacter: z
        .boolean()
        .default(false)
        .describe("True for the human player's own character, false for a companion/NPC-turned-character."),
      level: z.number().int().min(1).max(20).optional().describe("Starting level (default 1)"),
      subclass: z.string().optional().describe("Needed when level reaches the class's subclass level (3): exact SRD 2024 subclass name"),
      feats: z
        .array(z.object({
          level: z.number().int().describe("A level the class grants a feat choice at (4/8/12/16, plus 6/14 for Fighter; 19)"),
          featChoice: z.string().describe('SRD 2024 feat name, e.g. "Ability Score Improvement"'),
          abilityScoreIncrease: abilityIncreaseSchema.optional().describe("Only for Ability Score Improvement: one ability +2, or two +1"),
          featAbilityChoice: abilitySchema.optional().describe("Which ability a half-feat's +1 goes to, when it offers a choice"),
        }).strict())
        .optional()
        .describe("One entry per feat level up to level"),
    }).strict(),
  },
  async ({
    name,
    species,
    class: characterClass,
    background,
    abilityScores,
    abilityScoreIncrease,
    armor,
    shield,
    skillProficiencies,
    toolProficiencies,
    backgroundToolChoice,
    expertise,
    classEquipmentChoice,
    backgroundEquipmentChoice,
    isPlayerCharacter,
    level,
    subclass,
    feats,
  }) => {
    if (exists(name)) {
      throw new Error(`Character "${name}" already exists. Use a different name.`)
    }
    const built = buildCharacterFromSRD({
      name,
      species,
      class: characterClass,
      background,
      abilityScores,
      abilityScoreIncrease,
      armor,
      shield,
      skillProficiencies,
      toolProficiencies,
      backgroundToolChoice,
      expertise,
      classEquipmentChoice,
      backgroundEquipmentChoice,
    })
    const character = new Character({ ...built, isPlayerCharacter })
    const levelUps = level && level > 1 ? levelUpTo(character, level, { subclass, feats }) : []
    if (levelUps.length === 0 && (subclass || feats?.length)) throw new Error("subclass and feats need a level above 1.")
    syncSpellSlots(character)
    saveAndSync(character)
    const classFeatureProgressions = classFeatureProgressionsAtLevel(character.characterClass!, character.level ?? 1, character.subclass)
    const featuresGained = levelUps.flatMap(r => r.newLevelFeatures)
    return json({ ...character.toJSON(), classFeatureProgressions, ...(featuresGained.length ? { featuresGained } : {}) })
  },
)

server.registerTool(
  "generate_companion",
  {
    title: "Generate a random companion",
    description:
      "Roll a whole companion instead of designing one, at the party's level unless `level` says otherwise (hit points, a random subclass and Ability Score Improvements rolled on the way up): species and class (preferring ones the party doesn't have yet), any background (homebrew included), 4d6-drop-lowest scores rerolled if weak (the highest in the class's primary ability, Con kept at 10+ when it can be, the rest in rolled order), the background's +2 in that ability when allowed, skills, a real starting kit (never the gold-only option), a caster's cantrips and prepared spells from its class list (not its subclass's always-prepared ones), weapon masteries, and a persona from the NPC tables (name, voice, want, motivation with its drive, and in quirks: a quirk, temperament, virtue, flaw, look and reactions to pressure). Saves it with that persona and, when a campaign is active, adds it to the party. Play the result as rolled -- an odd combination is the point, don't reroll toward something typical. Call once per companion. With `fromNpc`, an existing campaign NPC (such as the seed's companion) becomes the companion instead: same rolled build, but its name, its motive as the motivation, its description as the look (and its past: no rolled former occupation), the species that description names (dwarven counts as Dwarf), the class its stat block reads as (priest: Cleric, mage: Wizard, scout: Ranger, ...), and the NPC entry is removed once it joins the party. It refuses a defeated or unfriendly NPC, and one of an active villain's circle until play has turned them (their disposition leads with a friendly word).",
    inputSchema: z.object({
      level: z.number().int().min(1).max(20).optional()
        .describe("Level to build them at. Omit to match the party's highest level (1 with no party)."),
      fromNpc: z.string().optional()
        .describe("Name of a living campaign NPC to turn into this companion (needs an active campaign)."),
    }).strict(),
  },
  async ({ level, fromNpc }) => {
    const campaign = campaignExists() ? loadCampaign() : null
    const { character, formerOccupation } = generateCompanion(campaign, level, undefined, { fromNpc })
    return reply(
      `${character.name}: ${character.race} ${character.characterClass} (${character.background})${formerOccupation ? `, once a ${formerOccupation}` : ""}`,
      { ...character.toJSON(), formerOccupation, ...(campaign ? { partyMembers: campaign.partyMembers } : {}) },
    )
  },
)

server.registerTool(
  "character_set_persona",
  {
    title: "Set a character's companion persona",
    description:
      "Load a saved character, merge the given fields into its persona (creating one if absent), and save. Descriptive only, like race/background -- never read by any mechanic. Use this to give a party companion a distinct voice the DM can voice consistently (and dispatch a subagent to roleplay), separate from the human player's own character (isPlayerCharacter: true, see character_set_player_character), which typically has no persona set. Fields omitted here are left untouched on an existing persona; `voice` should be supplied the first time a persona is created. A companion is only voiced in play (dm-persona.md's subagent-dispatch rule) once they're both in the active campaign's party (party_member) AND have a persona -- if this is called before party_member, the response includes a warning note rather than failing, since a persona is sometimes legitimately set on a non-party NPC.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      voice: z.string().optional().describe("How they talk -- cadence, vocabulary, verbal tics"),
      quirks: z.string().optional().describe("Habits, mannerisms, running jokes"),
      motivation: z.string().optional().describe("What they personally want, independent of the party's current quest"),
      bondToPlayer: z.string().optional().describe("Their read on / relationship to the human player's character"),
      bonds: z
        .array(
          z
            .object({
              target: z.string().trim().min(1).max(80).describe("Name of the person this bond is toward (PC, fellow companion, or NPC)"),
              stance: z
                .string()
                .trim()
                .max(40)
                .describe('Directional stance toward this person, e.g. "hate", "resentful", "wary", "indifferent", "respectful", "warm", "fond", "loyal", "infatuated", "in love" (empty string removes)'),
              note: z.string().trim().max(240).optional().describe("Short private reason or nuance behind this stance"),
            })
            .strict(),
        )
        .max(30)
        .optional()
        .describe("Private directional feelings toward specific people (PC, fellow companions, recurring NPCs), merged with existing bonds. Pass empty stance to remove an entry. Kept hidden from the player-facing Party Sheet and isolated to this companion's own subagent."),
      journal: z.string().max(4000).optional().describe("Private first-person subjective memory (what this companion witnessed, suspects, trusts, or fears — even mistaken theories). Saved at checkpoints and fed ONLY back to this companion's isolated subagent."),
    }).strict(),
  },
  async ({ name, voice, quirks, motivation, bondToPlayer, bonds, journal }) => {
    const character = loadOrThrow(name)
    const bondsMap = bonds
      ? Object.fromEntries(
          bonds.map(b => [b.target, b.stance.trim() ? { stance: b.stance, ...(b.note ? { note: b.note } : {}) } : null]),
        )
      : undefined
    const persona = character.setPersona({ voice, quirks, motivation, bondToPlayer, bonds: bondsMap, journal })
    saveAndSync(character)
    let warning: string | undefined
    if (campaignExists()) {
      const campaign = loadCampaign()
      if (!campaign.hasPartyMember(name)) {
        warning =
          `'${name}' is not currently in this campaign's party (partyMembers). dm-persona.md's companion-voicing ` +
          "rules (dispatching a subagent for their dialogue/reactions) only apply to party members with a persona -- " +
          "without party_member, this character won't be treated as a companion in play. Call party_member " +
          "if that's the intent."
      }
    }
    return json({ name, persona, ...(warning ? { warning } : {}) })
  },
)

server.registerTool(
  "character_alignment",
  {
    title: "Set or shift a character's 2-axis alignment",
    description:
      "Track a character's dynamic 2-axis alignment (-100..+100 on Law/Chaos and Good/Evil, deriving the classic 9-alignment label). " +
      "Use `preset` and/or exact `lawChaos`/`goodEvil` to initialize a baseline from initial sentiments, OR pass `lawDelta`/`goodDelta` with `reason` to shift dynamically after meaningful in-play deeds (minor ±3..6, notable ±8..15, defining ±18..25). " +
      "Updates the live Party Sheet compass automatically and feeds into companion reactions and private directional bonds. Do not mix baseline set fields with delta shift fields in one call.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      preset: z.enum(ALIGNMENT_PRESETS).optional().describe("Initialize baseline from a classic 9-alignment preset (sets ±55 / 0)"),
      lawChaos: z.number().int().min(-100).max(100).optional().describe("Set exact Law/Chaos coordinate (-100 Pure Chaos .. 0 Neutral .. +100 Pure Law)"),
      goodEvil: z.number().int().min(-100).max(100).optional().describe("Set exact Good/Evil coordinate (-100 Pure Evil .. 0 Neutral .. +100 Pure Good)"),
      lawDelta: z.number().int().min(-50).max(50).optional().describe("Dynamic shift along Law/Chaos (+ toward Lawful, - toward Chaotic)"),
      goodDelta: z.number().int().min(-50).max(50).optional().describe("Dynamic shift along Good/Evil (+ toward Good, - toward Evil)"),
      reason: z.string().trim().min(3).max(200).optional().describe("Short description of the deed or sentiment (required when shifting)"),
    }).strict(),
  },
  async ({ name, preset, lawChaos, goodEvil, lawDelta, goodDelta, reason }) => {
    const isSet = preset !== undefined || lawChaos !== undefined || goodEvil !== undefined
    const isShift = lawDelta !== undefined || goodDelta !== undefined
    if (isSet && isShift) throw new Error("Pass either baseline fields (preset/lawChaos/goodEvil) OR shift deltas (lawDelta/goodDelta), not both.")
    if (!isSet && !isShift) throw new Error("Pass preset/lawChaos/goodEvil to set alignment, or lawDelta/goodDelta with reason to shift it.")

    const character = loadOrThrow(name)
    let at: string | undefined
    if (campaignExists()) {
      const clock = loadCampaign().worldClock
      if (clock) {
        const wc = worldClockView(clock)
        at = wc.festival ? `${wc.festival}, ${wc.year} ${wc.era}` : `${wc.day} ${wc.month}, ${wc.year} ${wc.era}`
      }
    }

    if (isSet) {
      const summary = character.setAlignment({ preset, lawChaos, goodEvil, reason, at })
      saveAndSync(character)
      return reply(
        `${character.name} alignment set to ${summary.label} (Law/Chaos ${summary.lawChaos >= 0 ? "+" : ""}${summary.lawChaos}, Good/Evil ${summary.goodEvil >= 0 ? "+" : ""}${summary.goodEvil})`,
        { name: character.name, alignment: summary },
      )
    }

    if (!reason) throw new Error("reason is required when shifting alignment.")
    const result = character.shiftAlignment({ lawDelta, goodDelta, reason, at })
    saveAndSync(character)
    const parts: string[] = []
    if (result.after.lawChaos !== result.before.lawChaos) {
      const d = result.after.lawChaos - result.before.lawChaos
      parts.push(`Law/Chaos ${d > 0 ? "+" : ""}${d}`)
    }
    if (result.after.goodEvil !== result.before.goodEvil) {
      const d = result.after.goodEvil - result.before.goodEvil
      parts.push(`Good/Evil ${d > 0 ? "+" : ""}${d}`)
    }
    const boundaryNote = result.crossedBoundary ? ` (shifted from ${result.before.label} to ${result.after.label})` : ""
    return reply(
      `${character.name} alignment: ${parts.join(", ")} -> ${result.after.label}${boundaryNote}`,
      { name: character.name, ...result },
    )
  },
)

server.registerTool(
  "character_set_player_character",
  {
    title: "Set whether a character is the human player's own",
    description:
      "Load a saved character, set isPlayerCharacter, and save. Purely descriptive, like persona -- never read by any mechanic, and not enforced to be true on exactly one saved character. Use this to (re)designate the human player's own character after creation, since create_character/create_character_from_srd only take isPlayerCharacter at creation time.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      isPlayerCharacter: z
        .boolean()
        .describe("True for the human player's own character, false for a companion/NPC-turned-character"),
    }).strict(),
  },
  async ({ name, isPlayerCharacter }) => {
    const character = loadOrThrow(name)
    character.isPlayerCharacter = isPlayerCharacter
    saveAndSync(character)
    return json({ name, isPlayerCharacter: character.isPlayerCharacter })
  },
)

server.registerTool(
  "character_set_expertise",
  {
    title: "Set a character's Expertise skills",
    description:
      "Load a saved character, replace their Expertise list, and save. A skill with Expertise adds the proficiency bonus twice on character_ability_check when that skill is passed. Each skill must already be one of their proficiencies. Pass the full list (e.g. a Rogue reaching level 6 adds two more to their first two).",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      skills: z.array(z.string()).describe('Every skill with Expertise, e.g. ["Stealth", "Sleight of Hand"]'),
    }).strict(),
  },
  async ({ name, skills }) => {
    const character = loadOrThrow(name)
    validateExpertise(character.proficiencies, skills)
    character.expertise = skills
    saveAndSync(character)
    return json({ name, expertise: character.expertise })
  },
)


server.registerTool(
  "get_character",
  {
    title: "Get a character's sheet",
    description:
      "Load and return a saved character by name, including computed status (isDead, isUnconscious, isIncapacitated, exhaustionLevel, effectiveSpeed, effectiveAC) alongside the stored sheet fields.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
    }).strict(),
  },
  async ({ name }) => {
    return json(characterView(loadOrThrow(name)))
  },
)

server.registerTool(
  "list_characters",
  {
    title: "List all saved characters",
    description:
      "List every saved character's roster summary (name, isPlayerCharacter, level, hp, maxHP, ac, conditions, isDead, isUnconscious) as `characters` -- for browsing what exists without a get_character call per name. An unreadable character file is named in `skipped` instead of failing the whole list.",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    const { characters, skipped } = listCharacters()
    return json({ characters: characters.map(characterSummary), ...(skipped.length > 0 ? { skipped } : {}) })
  },
)

server.registerTool(
  "delete_character",
  {
    title: "Delete a character",
    description: "Delete a saved character by name. Also removes them from the active campaign's party (other campaigns keep the name until they're active).",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
    }).strict(),
  },
  async ({ name }) => {
    assertNotInEncounter(currentEncounter, name)
    const campaign = campaignExists() ? loadCampaign() : null
    deleteCharacter(name)
    // Otherwise a later character with the same name would silently rejoin the party.
    const inParty = campaign?.hasPartyMember(name)
    if (campaign && inParty) {
      campaign.removePartyMember(name)
      saveCampaign(campaign)
    }
    return json({ name, deleted: true, ...(inParty ? { removedFromParty: true } : {}) })
  },
)

server.registerTool(
  "character_ability_check",
  {
    title: "Roll an ability check or saving throw for a character",
    description:
      "Load a saved character and roll a d20-based ability check or saving throw using their stored modifier. Folds in equipped items'/traits' abilityCheckBonus on a check and their savingThrowBonus when isSavingThrow is true (a Stone of Good Luck carries both). Set isSavingThrow: true for a saving throw -- especially against an incapacitated character (Paralyzed/Stunned/Unconscious/Petrified/Incapacitated), where the default ability-check mode throws instead of resolving the save.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      ability: abilitySchema,
      dc: z.number().int().min(1).max(40).describe("Target Difficulty Class"),
      skill: z
        .string()
        .optional()
        .describe(
          'Skill name (e.g. "Survival") to auto-derive `proficient` from the character\'s proficiencies list, case-insensitive, and Expertise (proficiency bonus added twice) from its expertise list (see character_set_expertise). Ignored if `proficient` is also explicitly passed.',
        ),
      proficient: z
        .boolean()
        .optional()
        .describe(
          "Whether the character is proficient in this check/save. If omitted and `skill` is given, derived from the character's proficiencies list; otherwise defaults to false. Pass this explicitly to override the derived value (e.g. a proficiency not modeled as a skill name string); doing so also skips Expertise.",
        ),
      ...advantageSchema,
      isSavingThrow: z
        .boolean()
        .default(false)
        .describe(
          "Whether this is a saving throw rather than an ability check. Saving throws are exempt from the incapacitation throw and instead auto-fail Str/Dex for Paralyzed/Stunned/Unconscious/Petrified.",
        ),
      requiresAction: z
        .boolean()
        .default(true)
        .describe(
          "Whether this check is part of taking an action. Incapacitated characters (per the SRD, \"can't take actions or reactions\") throw when true (the default); pass false for a reactive/passive check (e.g. a passive Perception check) that isn't an action, which an incapacitated character can still make.",
        ),
      requiresSight: z
        .boolean()
        .default(false)
        .describe(
          "Whether this check requires sight (e.g. a Perception check to see something). A Blinded character automatically fails it, per the SRD's unconditional rule. Ignored when isSavingThrow is true.",
        ),
      requiresHearing: z
        .boolean()
        .default(false)
        .describe(
          "Whether this check requires hearing (e.g. a Perception check to hear something). A Deafened character automatically fails it, per the SRD's unconditional rule. Ignored when isSavingThrow is true.",
        ),
    }).strict(),
  },
  async ({
    name,
    ability,
    dc,
    skill,
    proficient,
    advantage,
    disadvantage,
    isSavingThrow,
    requiresAction,
    requiresSight,
    requiresHearing,
  }) => {
    // No save() needed here -- rollAbilityCheck doesn't mutate stored state.
    const character = loadOrThrow(name)
    const resolvedProficient =
      proficient !== undefined
        ? proficient
        : skill !== undefined
          ? hasSkill(character.proficiencies, skill)
          : undefined
    // Expertise is a skill-check feature: never on a save, and an explicit `proficient` overrides it.
    const expertise = !isSavingThrow && proficient === undefined && skill !== undefined && hasSkill(character.expertise, skill)
    const result = character.rollAbilityCheck(ability, dc, {
      proficient: resolvedProficient,
      expertise,
      advantage,
      disadvantage,
      isSavingThrow,
      requiresAction,
      requiresSight,
      requiresHearing,
    })
    return reply(
      checkLine(`${character.name} ${skill ?? ability} ${isSavingThrow ? "save" : "check"}`, result),
      result,
    )
  },
)

server.registerTool(
  "character_attack",
  {
    title: "Make an attack for a character",
    description:
      "Load a saved character and roll an attack (with damage on a hit) using their stored modifier, including equipped items' attackBonus/damageBonus. Pass weapon (exact SRD or homebrew weapon name) to roll its dice, its extra damage, its own +N and STR/DEX/finesse automatically, or ability and damageNotation (no weapon-slot item's bonus applies then, e.g. a spell attack). Extra damage against one creature type (e.g. 3d6 vs dragon) rolls only when targetName is a monster of that type; otherwise it comes back in skippedExtras for you to apply by hand. Doesn't apply the damage. Inside an encounter, prefer encounter_attack, which reads the target's AC and applies the damage in one call.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      ability: abilitySchema.optional().describe("Ability for the attack; required without weapon, overrides the weapon's pick with it"),
      damageNotation: z.string().optional().describe('Damage dice notation, e.g. "1d8+3"; required without weapon'),
      weapon: z.string().optional().describe('Weapon name, e.g. "Rapier" or a homebrew weapon -- replaces damageNotation'),
      targetAC: z.number().int().min(1).max(40).describe("Target's Armor Class"),
      proficient: z
        .boolean()
        .optional()
        .describe("Whether the character is proficient with this attack (default true)"),
      ...advantageSchema,
      vulnerable: z
        .boolean()
        .default(false)
        .describe("Target is vulnerable: double the damage"),
      resistant: z
        .boolean()
        .default(false)
        .describe("Target is resistant: halve the damage"),
      immune: z
        .boolean()
        .default(false)
        .describe("Target is immune to this damage type: no damage at all"),
      targetConditions: z
        .array(z.string())
        .default([])
        .describe(
          'The target\'s active condition names, e.g. ["Paralyzed", "Prone"] -- drives target-side advantage/disadvantage and the Paralyzed/Unconscious auto-crit-within-5-feet rule. Ignored when targetName is given and resolves to a combatant in the active encounter -- that combatant\'s own tracked conditions are used instead.',
        ),
      targetName: z
        .string()
        .optional()
        .describe(
          "Name of the target combatant in the active encounter (see start_encounter/get_encounter). When given, the target's conditions are auto-resolved from the encounter instead of requiring targetConditions by hand. Throws if there's no active encounter or no combatant by that name.",
        ),
      withinFiveFeet: z
        .boolean()
        .default(false)
        .describe(
          "Whether this attack is within 5 feet of the target (melee range). Defaults to false since nothing else here tracks range -- pass true explicitly for melee attacks against a Prone/Paralyzed/Unconscious target to get their range-dependent effects.",
        ),
      ...turnRuleSchema,
    }).strict(),
  },
  async ({
    name,
    ability,
    damageNotation,
    weapon,
    targetAC,
    proficient,
    advantage,
    disadvantage,
    vulnerable,
    resistant,
    immune,
    targetConditions,
    targetName,
    withinFiveFeet,
    asReaction,
    dmOverride,
  }) => {
    // No save() needed here -- attack() doesn't mutate the attacker's stored state
    // (applying resulting damage to whoever got hit is a separate take_damage call).
    const character = loadOrThrow(name)
    let resolvedTargetConditions: { name: string }[]
    let targetType: string | undefined
    // In a fight, a combatant's attack counts against its turn, as in encounter_attack.
    const inFight = currentEncounter?.combatants.some(c => c.name === character.name) ?? false
    const commitTurn = inFight && !dmOverride ? checkTurnCost(currentEncounter!, character.name, asReaction ? "reaction" : "attack") : undefined
    if (inFight && dmOverride) logRuling(`${character.name} attacked outside the turn rules: ${dmOverride}`)
    if (targetName) {
      assertEncounterActive(currentEncounter)
      const targetCombatant = currentEncounter.combatantNamed(targetName)
      resolvedTargetConditions = targetCombatant.conditions ?? []
      targetType = targetCreatureType(currentEncounter, targetName)
    } else {
      resolvedTargetConditions = targetConditions.map(c => findCondition(c) as { name: string })
    }
    const options = { proficient, advantage, disadvantage, vulnerable, resistant, immune, targetConditions: resolvedTargetConditions, withinFiveFeet }
    if (weapon) {
      const { line, attack, ...rest } = weaponAttack(character, weapon, targetAC, { ...options, ability, targetName, targetType })
      commitTurn?.()
      return reply(line, { ...attack, ...rest })
    }
    if (!ability || !damageNotation) throw new Error('Pass weapon, or ability and damageNotation (e.g. "str", "1d8+3").')
    const result = character.attack(ability, damageNotation, targetAC, options)
    commitTurn?.()
    return reply(attackLine(character.name, result, targetName), result)
  },
)

server.registerTool(
  "apply_damage",
  {
    title: "Apply damage to a character or combatant",
    description:
      "Reduce hp (clamped at 0). The name is a combatant of the current fight (persisted or ad-hoc) or, with no fight or outside it, a saved character. " +
      "A saved character goes through their sheet's rules: temp hp absorbs damage first, a hit at 0 hp adds a failed death save (two on a critical), damage at or past max hp after reaching 0 kills outright (5e massive damage), " +
      "and damageType is halved by their item/trait resistances. For a monster, damageType applies its stat block's resistance, vulnerability or immunity to that type. " +
      "A conditional entry (e.g. \"from nonmagical weapons\") is reported, not applied: decide it and pass the adjusted amount without damageType.",
    inputSchema: z.object({
      name: z.string().describe("A combatant in the current fight, or a saved character"),
      amount: z.number().int().min(0).describe("Amount of damage to apply"),
      critical: z
        .boolean()
        .default(false)
        .describe("Whether the hit was a critical. Only matters for a character already at 0 hp: a critical counts as two failed death saves instead of one."),
      damageType: z.string().trim().min(3).optional().describe('Damage type, e.g. "fire": scaled by the target\'s own defenses against it (a saved character\'s item/trait resistances; a monster\'s exact-type stat-block resistance, vulnerability or immunity). Pass the raw amount: don\'t halve it yourself'),
    }).strict(),
  },
  async ({ name, amount, critical, damageType }) => {
    const { line, playerLine, data } = applyDamage(currentEncounter, name, amount, { critical, damageType })
    return reply(playerLine ?? line, { ...data, ...(playerLine && playerLine !== line ? { dmLine: line } : {}) })
  },
)

server.registerTool(
  "heal",
  {
    title: "Heal a character or combatant",
    description:
      "Increase hp (clamped at max hp). The name is a combatant of the current fight (persisted or ad-hoc) or a saved character; a saved character's sheet is healed and saved either way.",
    inputSchema: z.object({
      name: z.string().describe("A combatant in the current fight, or a saved character"),
      amount: z.number().int().min(0).describe("Amount to heal"),
    }).strict(),
  },
  async ({ name, amount }) => {
    const { line, data } = healTarget(currentEncounter, name, amount)
    return reply(line, data)
  },
)

server.registerTool(
  "character_death_save",
  {
    title: "Roll a death saving throw for a character",
    description:
      "Load a saved character and roll a d20 death saving throw against DC 10. stabilize: true instead makes a dying character stable " +
      "(after a successful DC 10 Medicine check, Spare the Dying or a Healer's Kit): no roll, saves reset, and the next damage starts them over.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      stabilize: z.boolean().optional().describe("Stabilize instead of rolling; anyone's action, so no turn check"),
    }).strict(),
  },
  async ({ name, stabilize }) => {
    const character = loadOrThrow(name)
    if (stabilize) {
      character.stabilize()
      saveAndSync(character)
      return reply(`${character.name} is stable at 0 HP.`, { name: character.name, hp: character.hp, stable: true })
    }
    if (currentEncounter?.combatants.some(c => c.name === character.name)) assertOwnTurn(currentEncounter, character.name, "A death save")
    const outcome = character.rollDeathSave()
    saveAndSync(character)
    return reply(
      deathSaveLine(character.name, outcome.roll, {
        hp: character.hp,
        successes: character.deathSaveSuccesses,
        failures: character.deathSaveFailures,
        isDead: character.isDead(),
      }),
      {
            name: character.name,
            hp: character.hp,
            deathSaveSuccesses: character.deathSaveSuccesses,
            deathSaveFailures: character.deathSaveFailures,
            isUnconscious: character.isUnconscious(),
            isDead: character.isDead(),
            roll: outcome.roll,
          },
    )
  },
)

server.registerTool(
  "add_condition",
  {
    title: "Add a condition, buff, or debuff to a character or combatant",
    description:
      "Add an active SRD condition (e.g. \"Prone\", \"Poisoned\"), spell buff (e.g. \"Bless\", \"Shield of Faith\", \"Dodging\", \"Rage\"), or combat debuff (e.g. \"Bane\", \"Hex\", \"Faerie Fire\", \"Vexed\", \"Sapped\", or a custom effect) by name. " +
      "The name is a combatant of the current fight or a saved character: a saved character gets it on their sheet (and in the fight, if they're in it), an ad-hoc/monster combatant keeps it on itself. " +
      "SRD conditions are mechanically enforced by character_ability_check, character_attack, encounter_attack, apply_damage and heal; all buffs/debuffs display color-coded on the Battle Map and tick down via next_turn when roundsRemaining is set.",
    inputSchema: z.object({
      name: z.string().describe("A combatant in the current fight, or a saved character"),
      condition: z.string().describe('Condition, buff, or debuff name, e.g. "Poisoned", "Bless", "Shield of Faith", "Hex"'),
      level: z
        .number()
        .int()
        .min(1)
        .max(6)
        .optional()
        .describe(
          'Only meaningful for "Exhaustion": the level to add (default 1). Stacks onto an existing Exhaustion level, capped at 6.',
        ),
      roundsRemaining: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Optional duration in rounds (1-100), ticked by next_turn. Omit for an indefinite effect (removed explicitly)."),
      kind: z
        .enum(["buff", "debuff"])
        .optional()
        .describe("Optional display classification for custom effects (auto-inferred for SRD conditions and common 5e buffs/debuffs)."),
      note: z
        .string()
        .max(160)
        .optional()
        .describe('Optional short mechanical reminder shown in Battle Map hover tooltips (e.g. "+1d4 to attacks & saves").'),
    }).strict(),
  },
  async ({ name, condition, level, roundsRemaining, kind, note }) => {
    const { line, data } = changeCondition(currentEncounter, name, condition, { add: true, level, roundsRemaining, kind, note })
    return reply(line, data)
  },
)

server.registerTool(
  "remove_condition",
  {
    title: "Remove a condition from a character or combatant",
    description: "Remove an active condition by name from a combatant of the current fight or a saved character, routed as add_condition.",
    inputSchema: z.object({
      name: z.string().describe("A combatant in the current fight, or a saved character"),
      condition: z.string().describe('Condition name, e.g. "Poisoned"'),
      levels: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Only meaningful for "Exhaustion": reduce the level by this amount instead of removing it entirely, dropping the condition once the level falls below 1. Omit to remove the condition outright.',
        ),
    }).strict(),
  },
  async ({ name, condition, levels }) => {
    const { line, data } = changeCondition(currentEncounter, name, condition, { add: false, levels })
    return reply(line, data)
  },
)

const tempHPExpirySchema = z
  .union([
    z.object({ rounds: z.number().int().describe("Rounds until this grant expires") }),
    z.object({
      rest: z
        .enum(["shortRest", "longRest"])
        .describe("The rest boundary that clears this grant if still unspent"),
    }),
  ])
  .optional()
  .describe(
    'Optional expiry for this grant -- either { "rounds": N } (decremented by next_turn) or { "rest": "shortRest" | "longRest" } (cleared by the matching rest tool). Omit for an indefinite grant, cleared only when spent or overwritten by a higher grant.',
  )

server.registerTool(
  "character_add_temp_hp",
  {
    title: "Grant temporary hit points to a character",
    description:
      "Load a saved character, grant temporary hit points, and save. Doesn't stack additively -- takes the higher of the current and new value, per 5e's rule. Absorbed by apply_damage/character_attack damage before real hp.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      amount: z.number().int().min(0).max(100).describe("Amount of temporary hit points to grant"),
      source: z
        .string()
        .optional()
        .describe('Display/provenance label for this grant (e.g. "Shield of Faith") -- not mechanically read.'),
      expiresIn: tempHPExpirySchema,
    }).strict(),
  },
  async ({ name, amount, source, expiresIn }) => {
    const character = loadOrThrow(name)
    const tempHP = character.addTempHP(amount, { source, expiresIn })
    saveAndSync(character)
    return json({ name, tempHP, tempHPSource: character.tempHPSource, tempHPExpiry: character.tempHPExpiry })
  },
)

server.registerTool(
  "character_spend_hit_dice",
  {
    title: "Spend hit dice to heal on a short rest",
    description:
      "Load a saved character, spend count hit dice (rolling the class's hit die + Constitution modifier per die, floored at 0 each), heal the total, decrement remaining hit dice, and save.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      count: z.number().int().min(1).max(20).describe("Number of hit dice to spend"),
      hitDieSize: z
        .number()
        .int()
        .optional()
        .describe(
          "Hit die size: 6, 8, 10 or 12. Required unless the character has a characterClass set, in which case it's resolved from SRD 2024 class data and this is ignored.",
        ),
      roll: z
        .boolean()
        .default(true)
        .describe("Roll each hit die (default) instead of taking the fixed average"),
    }).strict(),
  },
  async ({ name, count, hitDieSize, roll }) => {
    assertCanRest(currentEncounter)
    const character = loadOrThrow(name)
    const result = character.spendHitDice(count, resolveHitDieSize(character, hitDieSize), { roll })
    saveAndSync(character)
    return json({ name, ...result, hp: character.hp, hitDiceRemaining: character.hitDiceRemaining })
  },
)

server.registerTool(
  "character_short_rest",
  {
    title: "Take a short rest",
    description:
      "Load a saved character, restore every resource pool whose recharge is \"shortRest\" or \"both\" to max, and save. Refused during an encounter. Doesn't restore hp or hit dice -- spend hit dice separately via character_spend_hit_dice.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
    }).strict(),
  },
  async ({ name }) => {
    assertCanRest(currentEncounter)
    const character = loadOrThrow(name)
    const prevConc = character.concentration
    character.shortRest()
    saveAndSync(character)
    if (prevConc) clearSustainedSpellEffect(character.name, prevConc)
    expireTemporaryEffects({ maxDurationMinutes: 60, partyMembers: [character.name] })
    return json({ name, resources: character.resources })
  },
)

server.registerTool(
  "character_long_rest",
  {
    title: "Take a long rest",
    description:
      "Load a saved character, restore hp to max, restore all spent hit dice (2024 rule), restore every \"longRest\"/\"both\" resource pool to max, reduce Exhaustion by 1 level, and save. A character at 0 hp can't long rest (5e needs at least 1 hp): heal them first. Refused during an encounter.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
    }).strict(),
  },
  async ({ name }) => {
    assertCanRest(currentEncounter)
    const character = loadOrThrow(name)
    const prevConc = character.concentration
    character.longRest()
    saveAndSync(character)
    if (prevConc) clearSustainedSpellEffect(character.name, prevConc)
    expireTemporaryEffects({ maxDurationMinutes: 480, partyMembers: [character.name] })
    return json({
            name,
            hp: character.hp,
            hitDiceRemaining: character.hitDiceRemaining,
            exhaustionLevel: character.exhaustionLevel(),
            resources: character.resources,
          })
  },
)

server.registerTool(
  "party_short_rest",
  {
    title: "Take a short rest for the whole party",
    description:
      "Apply a short rest (character_short_rest's effect) to every character in the active campaign's partyMembers list, and save each. Requires an active campaign. When the campaign's Harptos worldClock is initialized, automatically advances in-game time by +1 hour and saves the campaign. Silently skips any partyMembers name with no matching saved character (e.g. deleted after being added to the party) or whose file fails to load, and dedupes partyMembers entries that resolve to the same character (e.g. a case-only variant).",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    const campaign = loadCampaign()
    const result = partyShortRest(campaign, currentEncounter)
    if (result.time) saveCampaign(campaign)
    return json(result)
  },
)

server.registerTool(
  "party_long_rest",
  {
    title: "Take a long rest for the whole party",
    description:
      "Apply a long rest (character_long_rest's effect) to every character in the active campaign's partyMembers list, and save each. Requires an active campaign. When the campaign's Harptos worldClock is initialized and at least one member rests, automatically advances in-game time by +8 hours and saves the campaign. Silently skips any partyMembers name with no matching saved character (e.g. deleted after being added to the party) or whose file fails to load, and dedupes partyMembers entries that resolve to the same character (e.g. a case-only variant). Dead or 0-hp members are skipped (a long rest needs at least 1 hp) and listed in skipped.",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    const campaign = loadCampaign()
    const result = partyLongRest(campaign, currentEncounter)
    if (result.time) saveCampaign(campaign)
    return json(result)
  },
)

const rechargeSchema = z
  .enum(["shortRest", "longRest", "both"])
  .describe("When this resource pool recharges")

server.registerTool(
  "character_resource",
  {
    title: "Set up or spend a character's resource pool",
    description:
      "A saved character's named limited-use pool (e.g. \"Rage\", \"Ki\"). With max and recharge it's added at full, or an existing one's max/recharge updated. With use, that many uses are spent (saved on success); success: false, with nothing changed, if the pool doesn't exist or doesn't have enough.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      resourceName: z.string().describe('Resource name, e.g. "Rage"'),
      max: z.number().int().min(1).max(20).optional().describe("Maximum uses, to add or update the pool"),
      recharge: rechargeSchema.optional(),
      use: z.number().int().min(1).max(20).optional().describe("Uses to spend instead"),
    }).strict(),
  },
  async ({ name, resourceName, max, recharge, use }) => {
    const character = loadOrThrow(name)
    if (use !== undefined) {
      if (max !== undefined || recharge !== undefined) throw new Error("Pass use to spend, or max and recharge to set up the pool -- not both.")
      const success = character.useResource(resourceName, use)
      if (success) saveAndSync(character)
      return json({ name, success, resource: character.getResource(resourceName) })
    }
    if (max === undefined || recharge === undefined) throw new Error("Setting up a pool needs max and recharge; to spend from it, pass use.")
    character.addResource(resourceName, max, recharge)
    saveAndSync(character)
    return json({ name, resources: character.resources })
  },
)

const abilityScoreSetSchema = z
  .object(Object.fromEntries(["str", "dex", "con", "int", "wis", "cha"].map(a => [a, z.number().int().min(1).max(30).optional()])))
  .strict()
  .optional()
const resistancesSchema = z.array(z.string().trim().min(3)).optional()

const inventoryItemBonusSchema = {
  slot: z
    .enum(["armor", "shield", "weapon", "accessory"])
    .optional()
    .describe(
      '"armor"/"shield" cap at 1 equipped simultaneously, "weapon" caps at 2 (two hands) -- equipping past the cap auto-unequips the oldest-equipped item(s) in that slot. "accessory" and omitted are uncapped.',
    ),
  acBonus: z
    .number()
    .int()
    .min(0)
    .max(3)
    .optional()
    .describe(
      'Flat AC bonus while equipped, e.g. a Ring of Protection\'s +1 or a +1 Chain Mail\'s magical bonus -- NOT the armor\'s full AC rating (Character.ac already represents base AC; for slot: "armor" this must be the bonus on top of it. Hand-typed bonuses run 0 to +3 (catalog items bring their own)).',
    ),
  attackBonus: z.number().int().min(-3).max(3).optional().describe('Flat attack roll bonus while equipped, e.g. a +1 weapon. On a slot: "weapon" item it applies only to attacks made with that weapon by name, and replaces the catalog\'s +N'),
  damageBonus: z
    .number()
    .int()
    .min(-3)
    .max(3)
    .optional()
    .describe("Flat damage bonus while equipped, e.g. a +1 weapon (not doubled on a critical hit, per 5e rules)"),
  savingThrowBonus: z
    .number()
    .int()
    .min(-3)
    .max(3)
    .optional()
    .describe("Flat bonus to all saving throws while equipped, e.g. a Ring of Protection's +1"),
  abilityCheckBonus: z
    .number()
    .int()
    .min(-3)
    .max(3)
    .optional()
    .describe(
      "Flat bonus to all ability checks while equipped, e.g. a Stone of Good Luck's +1 (which also carries savingThrowBonus: 1). Separate from savingThrowBonus -- pass both for a Luckstone, only the save bonus for a Ring of Protection.",
    ),
  abilityScores: abilityScoreSetSchema.describe('Scores the item sets while equipped, never lowering one, e.g. Gauntlets of Ogre Power { str: 19 }. Max HP follows a Con change.'),
  resistances: resistancesSchema.describe('Damage types resisted while equipped, e.g. ["fire"]'),
}

server.registerTool(
  "character_item",
  {
    title: "Add, equip, unequip or remove an inventory item",
    description:
      "Change one item on a saved character's inventory. remove: true takes it out entirely (dropped, sold, consumed), or with quantity just that many of a stack; quantity adds to a carried stack of the same name. For an item already carried, equipped alone equips it (auto-unequipping the oldest-equipped item in a capped slot) or unequips it. Otherwise it's added (equipped: true to start equipped). " +
      "A catalog item (SRD magic item, magic-item-mechanics.json, or homebrew with mechanics; exact name) brings its own slot, bonuses, ability scores, resistances and charges (a long-rest resource named after the item), so don't type known bonuses by hand: anything you pass wins, and fromCatalog lists what the catalog filled in. A weapon's +N stays with the weapon (read at attack time). For an item the catalog doesn't know, or one whose bonus varies per copy (e.g. 2014 \"Armor, +1, +2, or +3\"), pass the bonuses yourself; srd_lookup shows the item's text.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      itemName: z.string().describe('Name of the item, e.g. "Ring of Protection"'),
      equipped: z.boolean().optional().describe("Equip (true) or unequip (false) a carried item; with an added item, whether it starts equipped"),
      remove: z.literal(true).optional().describe("Remove the item instead"),
      quantity: z.number().int().min(1).max(10000).optional().describe("How many: added to a carried stack of the same name (torches, flasks of oil), or with remove: true, how many to take off it (omitted: the whole entry)"),
      baseWeapon: z.string().optional().describe('The weapon a magic weapon is built on, for "any sword" items, e.g. "Longsword"'),
      baseArmor: z.string().optional().describe('The armor an "any armor" magic item is built on, e.g. "Plate Armor" for Armor of Resistance: its AC is what wearing it computes from'),
      ...inventoryItemBonusSchema,
    }).strict(),
  },
  async ({ name, itemName, equipped, remove, quantity, ...added }) => {
    const character = loadOrThrow(name)
    if (remove) {
      assertRemoveOnly({ equipped, ...added })
      withArmorRefresh(character, itemName, () => character.removeItem(itemName, quantity))
      saveAndSync(character)
      return json({ name, removed: itemName, inventory: character.inventory })
    }
    const carried = character.inventory.some(i => i.name.toLowerCase() === itemName.toLowerCase())
    const adding = !carried || quantity !== undefined || Object.values(added).some(v => v !== undefined)
    if (!adding) {
      if (equipped === undefined) throw new Error(`${character.name} already carries ${itemName}: pass equipped to equip or unequip it, remove: true to drop it, or bonuses to add another.`)
      const result = withArmorRefresh(character, itemName, () => (equipped ? character.equipItem(itemName) : character.unequipItem(itemName)))
      saveAndSync(character)
      return json({ name, inventory: character.inventory, ...(result ?? {}) })
    }
    const result = withArmorRefresh(character, itemName, () => addItemFromCatalog(character, { name: itemName, ...added, quantity, equipped: equipped ?? false }))
    saveAndSync(character)
    logRuling(`${character.name} was given ${itemName} (character_item)`)
    return json({ name, inventory: character.inventory, ...result })
  },
)

const traitBonusSchema = {
  acBonus: z.number().int().min(-5).max(2).optional().describe("Flat AC bonus, e.g. the Defense fighting style's +1"),
  attackBonus: z.number().int().min(-5).max(2).optional().describe("Flat attack roll bonus"),
  damageBonus: z.number().int().min(-5).max(2).optional().describe("Flat damage bonus, e.g. the Dueling fighting style's +2"),
  savingThrowBonus: z.number().int().min(-5).max(2).optional().describe("Flat bonus to all saving throws"),
  abilityCheckBonus: z.number().int().min(-5).max(2).optional().describe("Flat bonus to all ability checks (unconditional traits only)"),
  abilityScores: abilityScoreSetSchema.describe("Scores the trait sets, never lowering one. Max HP follows a Con change."),
  resistances: resistancesSchema.describe('Damage types always resisted, e.g. a Tiefling\'s ["fire"]'),
  appliesTo: z.enum(["melee weapon", "ranged weapon"]).optional().describe('Limit attackBonus/damageBonus to weapon attacks of this kind, e.g. Archery: attackBonus 2, "ranged weapon". Spell attacks never get it'),
}

server.registerTool(
  "character_trait",
  {
    title: "Add or remove a permanent trait bonus",
    description:
      "Add a permanent trait-based bonus to a saved character (from a species trait, class feature, feat, or background -- e.g. the Defense fighting style's +1 AC), or with remove: true take a trait away (a feat retrained, a curse lifted). Unlike inventory items, a trait is always active once granted -- no equip/slot concept. Bonuses are caller-supplied: this tool doesn't parse SRD trait/feat text, since most trait/feat effects (Rage, Sneak Attack, Fire's Burn, ...) are conditional or resource-gated rather than a flat always-on number -- only add one here for a genuinely unconditional bonus. Use character_item instead for anything equippable.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      traitName: z.string().describe('Name of the trait, e.g. "Fighting Style: Defense"'),
      remove: z.literal(true).optional().describe("Remove the trait instead (name only)"),
      source: z
        .enum(["species", "class", "subclass", "background", "feat"])
        .optional()
        .describe("Where this trait came from -- provenance/display only"),
      ...traitBonusSchema,
    }).strict(),
  },
  async ({ name, traitName, remove, ...trait }) => {
    const character = loadOrThrow(name)
    if (remove) {
      assertRemoveOnly(trait)
      withArmorRefresh(character, traitName, () => character.removeTrait(traitName))
      saveAndSync(character)
      return json({ name, removed: traitName, traits: character.traits })
    }
    withArmorRefresh(character, traitName, () => character.addTrait({ name: traitName, ...trait }))
    saveAndSync(character)
    logRuling(`${character.name} was granted the trait ${traitName} (character_trait)`)
    return json({ name, traits: character.traits })
  },
)

server.registerTool(
  "generate_loot",
  {
    title: "Generate random loot",
    description:
      'Rolls a random item for a given party level: a magic item weighted by rarity (higher rarities only become eligible at higher levels), or a piece of mundane equipment. With a campaign active, magic items lean toward what its party can use (weapons and armor they are trained with, items their classes attune to) and partyLevel defaults to its average level. Magic items blend the SRD with the homebrew: when both have one of the rolled rarity, about three in four come from homebrew (marked homebrew: true). Draws from the cached 2024 SRD data by default (its Common magic items include Potion of Healing and Spell Scroll); a spell scroll comes with its spell rolled (spell, and its inventory name is "Spell Scroll: <spell>"); pass ruleset: "2014" to draw from the 2014 SRD cache instead -- applies to both kinds. By default just returns the roll for the DM to narrate/hand out; pass characterName to also deposit it straight into that character\'s inventory (unequipped, with its catalog mechanics filled in as character_item does; character_item to wear it). A deposited item\'s ruleset is preserved on the inventory entry, so a later srd_lookup call on it can pass the matching ruleset instead of guessing. Rarely the right tool for treasure: a won fight\'s comes from end_encounter spoils: true, and a lair, chest or quest reward from generate_hoard; use this for one stray item.',
    inputSchema: z.object({
      partyLevel: z.number().int().min(1).max(20).optional().describe("Party level (1-20) -- narrows which rarities can be rolled; defaults to the campaign party's average level"),
      kind: z.enum(["magic-item", "equipment"]).default("magic-item").describe("Roll a rarity-weighted magic item, or a piece of mundane equipment"),
      ruleset: z.enum(["2014", "2024"]).default("2024").describe("Which SRD cache to draw from -- applies to both magic-item and equipment rolls"),
      characterName: z.string().optional().describe("If given, add the rolled item directly to this saved character's inventory"),
    }).strict(),
  },
  async ({ partyLevel, kind, ruleset, characterName }) => {
    // Load first: a misspelled name must fail before the roll, or the next call is a free re-roll.
    const character = characterName ? loadOrThrow(characterName) : undefined
    const party = kind === "equipment" ? [] : campaignParty(campaignExists() ? loadCampaign() : null)
    const result =
      kind === "equipment" ? generateEquipmentLoot(ruleset) : generateMagicItemLoot(partyLevel ?? averagePartyLevel(party), ruleset, Math.random, party)
    if (!character) {
      return json(result)
    }
    const { fromCatalog } = addItemFromCatalog(character, { name: inventoryName(result), ruleset: result.ruleset })
    saveAndSync(character)
    return json({ ...result, characterName, inventory: character.inventory, fromCatalog })
  },
)

server.registerTool(
  "generate_hoard",
  {
    title: "Generate a treasure pile",
    description:
      "Rolls a treasure pile for a given party level: a lair, chest, cache, quest reward or found stash (not a body -- that's loot_creature). " +
      "Coins scale with the party's tier and the size (pocket, stash, hoard or legendary; rolled when omitted, mostly small), plus gems and art objects " +
      'named "<description> (N gp)" (sell_item pays their full value) and magic items rolled as generate_loot does (leaning toward what the campaign party can use; partyLevel defaults to its average). Pass characterName to put ' +
      "everything on that character's sheet (coins into gold). Returns a line to show the player: show it and don't add to it.",
    inputSchema: z.object({
      partyLevel: z.number().int().min(1).max(20).optional().describe("Party level (1-20) -- sets the tier of coins, valuables and magic items; defaults to the campaign party's average level"),
      size: z.enum(HOARD_SIZES).optional().describe("pocket, stash, hoard or legendary; omit to roll it"),
      ruleset: z.enum(["2014", "2024"]).default("2024").describe("Which SRD cache the magic items come from"),
      characterName: z.string().optional().describe("If given, deposit the coins, valuables and items with this saved character"),
    }).strict(),
  },
  async ({ partyLevel, size, ruleset, characterName }) => {
    const character = characterName ? loadOrThrow(characterName) : undefined
    const party = campaignParty(campaignExists() ? loadCampaign() : null)
    const hoard = generateHoard(partyLevel ?? averagePartyLevel(party), { size, ruleset, party, recent: loadRecentPicks().valuables })
    if (character) depositHoard(hoard, character, currentEncounter)
    rememberPicks(valuablePicks(hoard))
    return reply(hoardLine(hoard, characterName), { ...hoard, ...(characterName ? { characterName } : {}) })
  },
)

server.registerTool(
  "generate_mcguffin",
  {
    title: "Roll a MacGuffin into the campaign",
    description:
      "Rolls a campaign-defining quest object and writes it into the active campaign in one go: an active quest (the object, where it is, " +
      "its power and the brake on it, its curse, what studying it reveals, and escalation stages from 3-4 rival seekers), the seekers as NPCs " +
      "(sometimes someone the campaign already knows), where it is as a location, and its hidden truths (true purpose, twist, cost, how it ends) " +
      "as secrets, each with three clues. Every roll comes from here and is saved, so never reroll it. Show the player only the returned line " +
      "(the object); voice its legends in the world, through the seekers who spread them, from the quest notes. The player learns the rest through the world or by studying it (the quest notes list each fact's skill and DC; " +
      "reveal_secret when they find one). The object goes on a sheet only when a character takes it, and bonding is the player's choice: say a " +
      "cost exists before they bond. Defaults: partyLevel is the campaign party's average, tone the campaign's. 1 time in 6 the object is one of " +
      "the player's homebrew artifacts.",
    inputSchema: z.object({
      partyLevel: z.number().int().min(1).max(20).optional().describe("Party level (1-20); defaults to the campaign party's average level"),
      tone: z.enum(CAMPAIGN_TONES).optional().describe("Campaign tone that limits the rolled moods; defaults to the campaign's own tone"),
    }).strict(),
  },
  async ({ partyLevel, tone }) => {
    const recent = section(loadRecentPicks(), "mcguffin")
    const { mcguffin, quest } = withCampaign(campaign => {
      const rolled = generateMcGuffin(partyLevel ?? averagePartyLevel(campaignParty(campaign)), { tone: tone ?? campaign.tone, artifacts: homebrewArtifacts(), recent, npcNames: campaign.npcs.map(n => n.name), lineTopics: campaign.linesAndVeils?.lineTopics })
      return addMcGuffinToCampaign(campaign, rolled)
    })
    // Recorded only once the campaign has saved it, so a failed call doesn't use up a row.
    saveRecentPicks(withSection(loadRecentPicks(), "mcguffin", recordPicks(recent, mcguffin)))
    return reply(mcguffinLine(mcguffin), { quest, mcguffin })
  },
)

server.registerTool(
  "loot_creature",
  {
    title: "Search a defeated creature",
    description:
      "When a player searches a body: rolls what this creature was carrying -- the armor its stat block lists, the weapons it attacks " +
      "with (and their ammunition), coins by challenge rating, and a small chance of a magic item, or, now and then, a worthless keepsake (beasts carry nothing). During a fight, target is a downed " +
      "combatant, searched once only: loot before end_encounter. A living creature can't be looted this way -- that's a Sleight of Hand " +
      "check. target: \"all\" searches every downed, unsearched creature in the fight at once. With no fight active, target is an SRD monster name (nothing records that it was searched). Pass lootedBy to put the items " +
      "and coins straight onto that character's sheet. Returns a line to show the player.",
    inputSchema: z.object({
      target: z.string().describe('A downed combatant in the current fight, "all" for every downed one, or an SRD monster name when no fight is active'),
      lootedBy: z.string().optional().describe("Saved character who takes the loot (items into inventory, coins into gold)"),
    }).strict(),
  },
  async ({ target, lootedBy }) => {
    if (target === "all") {
      assertEncounterActive(currentEncounter)
      const bodies = lootAllCombatants(currentEncounter, lootedBy, loadRecentPicks().trinkets)
      rememberPicks(trinketPicks(bodies.flatMap(b => b.items)))
      return reply(lootAllLine(bodies, lootedBy), { bodies, ...(lootedBy ? { lootedBy } : {}) })
    }
    let loot: CreatureLoot & { note?: string }
    const recentTrinkets = loadRecentPicks().trinkets
    if (currentEncounter) {
      loot = lootCombatant(currentEncounter, target, lootedBy, recentTrinkets)
    } else {
      loot = lootCreature(findMonsterExact(target), recentTrinkets)
      if (lootedBy) depositLoot(loot, loadOrThrow(lootedBy), null)
    }
    rememberPicks(trinketPicks(loot.items))
    return reply(lootLine(loot, lootedBy), { ...loot, ...(lootedBy ? { lootedBy } : {}) })
  },
)

server.registerTool(
  "character_inspiration",
  {
    title: "Grant or spend Heroic Inspiration",
    description:
      "Grant a saved character Heroic Inspiration, or with use: true spend it if they have it (saving on success). Per the 2024 rules spending it is a reroll, not advantage: a success: true result means re-invoke whichever roll was just made and keep the new result, discarding the first.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      use: z.literal(true).optional().describe("Spend it instead of granting it"),
    }).strict(),
  },
  async ({ name, use }) => {
    const character = loadOrThrow(name)
    if (use) {
      const success = character.useInspiration()
      if (success) saveAndSync(character)
      return json({ name, success })
    }
    character.grantInspiration()
    saveAndSync(character)
    return json({ name, hasInspiration: character.hasInspiration })
  },
)

server.registerTool(
  "level_up_character",
  {
    title: "Level up a character",
    description:
      "Load a saved character, increase their level by 1, roll (or average) hit points for the new level, recompute their proficiency bonus, and save. GM-triggered (milestone-style) -- not gated on accumulated xp. Optionally records a subclass choice once the class's subclass-grant level is reached (or later, if the sheet has none yet).",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      hitDieSize: z.union([z.literal(6), z.literal(8), z.literal(10), z.literal(12)])
        .optional()
        .describe(
          "Hit die size (6, 8, 10 or 12). Required unless the character has a characterClass set, in which case it's resolved from SRD 2024 class data automatically.",
        ),
      roll: z
        .boolean()
        .default(true)
        .describe("Roll the hit die for hp gain (default) instead of taking the fixed average"),
      subclass: z
        .string()
        .optional()
        .describe(
          "SRD 2024 subclass name (see srd_lookup subclass), e.g. \"Champion\" -- valid at the class's subclass-grant level (3 for every cached class), or any later level-up for a sheet with no subclass yet (then every subclass feature up to the new level is listed). Exact name.",
        ),
      featChoice: z
        .string()
        .optional()
        .describe(
          "SRD 2024 feat name (see srd_lookup feat) -- only valid at a level the class grants a feat choice (4/8/12/16, plus 6/14 for Fighter; 19 for an Epic Boon feat).",
        ),
      abilityScoreIncrease: abilityIncreaseSchema
        .optional()
        .describe(
          "Required only when featChoice is \"Ability Score Improvement\": one ability +2, or two abilities +1 each (that feat's own rule -- distinct from a background's +3-total split).",
        ),
      featAbilityChoice: abilitySchema
        .optional()
        .describe(
          "Which ability gets the +1 from a half-feat (e.g. Grappler, or a Boon) that grants a built-in ability score increase. Required only when the chosen feat offers a choice among 2+ abilities; a feat with exactly one eligible ability applies automatically without this.",
        ),
    }).strict(),
  },
  async ({ name, hitDieSize, roll, subclass, featChoice, abilityScoreIncrease, featAbilityChoice }) => {
    const character = loadOrThrow(name)
    const result = resolveLevelUp(character, {
      hitDieSize,
      roll,
      subclass,
      featChoice,
      abilityScoreIncrease,
      featAbilityChoice,
    })
    saveAndSync(character)
    return json(result)
  },
)

/* -- Encounter Tooling -- */


/** Each campaign keeps its own fight, so changing campaigns mid-fight would strand this one where end_encounter can't reach it. */
function assertNoEncounterForCampaignChange(): void {
  if (currentEncounter) {
    throw new Error("An encounter is active. Call end_encounter or discard_encounter before starting, switching or deleting campaigns.")
  }
}

function assertEncounterActive(encounter: Encounter | null): asserts encounter is Encounter {
  if (!encounter) {
    throw new Error("No encounter is active. Call start_encounter first.")
  }
}

server.registerTool(
  "start_encounter",
  {
    title: "Start a combat encounter",
    description:
      "Roll initiative for a group of combatants and start tracking turn order, hp, and XP for the encounter. The response includes currentTurn, combatOver, and `upcoming` -- the next few turns computed with the real turn logic. Turn order skips dead characters and downed monsters, but a persisted character at 0 hp who isn't dead still gets a turn: on it, call character_death_save (unless they're stable -- 3 successes -- which needs no roll), then next_turn.",
    inputSchema: z.object({
      combatants: z
        .array(
          z.object({
            name: z.string().describe("Name of the combatant"),
            modifier: z
              .number()
              .int()
              .min(-5)
              .max(15)
              .default(0)
              .describe(
                "Flat modifier for the initiative roll. Ignored if this name matches a persisted character -- their dex modifier is used instead.",
              ),
            hp: z
              .number()
              .int()
              .min(0)
              .max(1000)
              .optional()
              .describe(
                "Current hp. Ignored for a persisted character or a monster (resolved automatically); required for a fully ad-hoc combatant.",
              ),
            maxHp: z
              .number()
              .int()
              .min(1)
              .max(1000)
              .optional()
              .describe(
                "Max hp. Ignored for a persisted character or a monster; required for a fully ad-hoc combatant.",
              ),
            ac: z
              .number()
              .int()
              .min(1)
              .max(30)
              .optional()
              .describe(
                "Armor Class. Ignored for a persisted character or a monster; required for a fully ad-hoc combatant.",
              ),
            xp: z
              .number()
              .int()
              .min(0)
              .max(155000)
              .default(0)
              .describe(
                "XP awarded if this combatant is defeated (0 for player characters). Ignored for a monster -- its SRD xp is used instead.",
              ),
            monster: z
              .string()
              .optional()
              .describe(
                "SRD monster name (see srd_lookup monster), e.g. \"Goblin\" -- resolves hp/ac/xp/initiative automatically instead of supplying them by hand. `name` stays the unique combat label (e.g. \"Goblin 1\") for multiple instances of the same monster.",
              ),
            team: z
              .string()
              .optional()
              .describe(
                "Free-text allegiance label, e.g. \"party\"/\"enemies\" -- drives combat-over detection (get_encounter/next_turn's combatOver).",
              ),
            visibleGear: z
              .array(z.string().trim().min(1).max(60))
              .max(12)
              .optional()
              .describe(
                "Optional observable armor, weapons, or appearance cues visible at a glance on the Battle Map tooltip (auto-extracted for SRD monsters; helpful for ad-hoc foes or custom gear).",
              ),
          }),
        )
        .default([])
        .describe("Combatants entering the encounter"),
      fromCheck: z
        .boolean()
        .default(false)
        .describe("Add the group the last encounter_check fight rolled (\"Goblin 1\", \"Goblin 2\", ... on team enemies), in addition to `combatants`. Used once; requires an active campaign. Combine with includeParty."),
      includeParty: z
        .boolean()
        .default(false)
        .describe(
          "Auto-add every name in the active campaign's partyMembers as a persisted-character combatant, in addition to `combatants` -- a party member already listed explicitly in `combatants` isn't duplicated (compared by slug identity, so a case/punctuation-only difference still counts as the same combatant), and a partyMembers name with no matching saved character is silently skipped. Requires an active campaign.",
        ),
    }).strict(),
  },
  async ({ combatants, fromCheck, includeParty }) => {
    const campaign = fromCheck || includeParty ? loadCampaign() : null
    const checked = fromCheck ? checkFightCombatants(campaign!.encounterClock?.lastFight) : []
    const effectiveCombatants = expandCombatantsWithParty([...checked, ...combatants], includeParty, includeParty ? campaign : null)
    currentEncounter = startEncounter(currentEncounter, effectiveCombatants)
    // Any fight, rolled or staged, resets the wandering-encounter danger and starts its lull; a used check fight is spent.
    if (campaignExists()) withCampaign(campaign => {
      campaign.encounterClock = afterFight(campaign.encounterClock ?? newClock())
      if (fromCheck) delete campaign.encounterClock.lastFight
    })
    return reply(turnSummary(currentEncounter), {
            round: currentEncounter.round,
            combatants: currentEncounter.combatants,
            currentTurn: currentEncounter.getCurrentTurn(),
            upcoming: currentEncounter.upcomingTurns(),
            combatOver: currentEncounter.isCombatOver(),
            version: currentEncounter.version,
          })
  },
)

server.registerTool(
  "get_encounter",
  {
    _meta: ENCOUNTER_VIEW_PANE,
    title: "Get the current encounter state",
    description:
      "Return the current combat encounter's turn order and state, including currentTurn, combatOver, and `upcoming` -- the next 3 turns computed with the real turn logic, each tagged with its round and whether it opens a new round. Turn order skips dead characters and downed monsters, but a persisted character at 0 hp who isn't dead still gets a turn: on it, call character_death_save (unless they're stable -- 3 successes -- which needs no roll), then next_turn.",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    assertEncounterActive(currentEncounter)
    return reply(turnSummary(currentEncounter), encounterView(currentEncounter))
  },
)

server.registerTool(
  "next_turn",
  {
    title: "Advance to the next turn",
    description:
      "Advance the current encounter to the next combatant's turn, ticking the timed conditions of the combatant whose turn just ended. For a persisted character, this calls Character.tickConditions() and saves the result (also ticking tempHP's own expiry). For an ad-hoc/monster combatant, it ticks the Combatant's own conditions list directly (see add_condition), since there's no persisted character backing them. The response includes currentTurn, combatOver, and `upcoming` -- the next few turns computed with the real turn logic. Turn order skips dead characters and downed monsters, but a persisted character at 0 hp who isn't dead still gets a turn: on it, call character_death_save (unless they're stable -- 3 successes -- which needs no roll), then next_turn.",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    assertEncounterActive(currentEncounter)

    const recharges = endTurn(currentEncounter)

    return reply([turnSummary(currentEncounter), ...recharges].join("\n"), {
            round: currentEncounter.round,
            turnIndex: currentEncounter.turnIndex,
            currentTurn: currentEncounter.getCurrentTurn(),
            upcoming: currentEncounter.upcomingTurns(),
            combatOver: currentEncounter.isCombatOver(),
            version: currentEncounter.version,
          })
  },
)

server.registerTool(
  "cast_spell",
  {
    title: "Cast a spell",
    description:
      "A saved character casts a 2024 SRD spell: checks it's on their class list, spends a spell slot (slots are resources on the sheet, back on a long rest -- a Warlock's on a short rest too) and, in a fight, the action, bonus action or reaction its casting time needs (one slot per turn). " +
      "A concentration spell replaces any other the caster holds; damage to a concentrating character rolls its Constitution save automatically. " +
      "Each target is resolved in the current encounter: a spell attack against its AC, a saving throw against the caster's DC (half damage where the spell says so), auto-hit damage, or healing; defenses apply as in encounter_attack. " +
      "The spell's other effects (conditions, areas, durations) are yours to apply from its text (srd_lookup). Without targets it just spends the slot and reports the numbers.",
    inputSchema: z.object({
      caster: z.string().describe("The saved character casting"),
      spell: z.string().describe('Spell name, e.g. "Fireball"'),
      slotLevel: z.number().int().min(1).max(9).optional().describe("Slot level to cast with (upcasting); defaults to the spell's level. Ignored for a cantrip"),
      damageType: z.string().trim().min(3).optional().describe('For a spell that offers a choice of damage type (Spirit Guardians, Fire Shield, the Prismatic colours), the one this casting deals, e.g. "necrotic"'),
      targets: z.array(z.string()).max(20).optional().describe("Combatants it affects: every creature in an area, or the one it targets. A spell with several darts or rays (Magic Missile, Scorching Ray) lists a target once per dart or ray, including the extra ones an upcast slot adds"),
      aoe: z.object({
        shape: z.enum(["circle", "cone", "line", "cube"]).optional().describe("Template shape; defaults to the spell's 2024 shape (sphere/cylinder -> circle)"),
        x: z.number().describe("Origin X in battle-map grid cells (e.g. 10.5 for cell center)"),
        y: z.number().describe("Origin Y in battle-map grid cells"),
        sizeFt: z.number().positive().max(120).optional().describe("Radius/length/side in feet; defaults to the spell's 2024 shape size"),
        angleDeg: z.number().optional().describe("Direction in degrees (0=E, 90=S, 180=W, 270=N) for cone, line, or cube"),
        widthFt: z.number().positive().max(60).optional().describe("Width in feet for line AoEs (default 5)"),
        excludeCaster: z.boolean().optional().describe("Exclude caster from resolved targets (defaults true for cones and lines)"),
        excludeAllies: z.boolean().optional().describe("Exclude same-team allies (e.g. Sculpt Spells / Careful Spell)"),
      }).strict().optional().describe("Place an AoE template on the active Battle Map to auto-select all living targets inside it (excluding creatures behind Total Cover / walls) and auto-apply DEX save cover"),
      asReaction: z.boolean().optional().describe("Cast as the caster's reaction, off its turn (e.g. Shield)"),
      dmOverride: z.string().trim().min(3).optional().describe('Skip the class-list and turn checks for a reason the rules allow (e.g. "Life Domain spell", "readied action"); logged as a DM ruling'),
      freeCast: z.boolean().optional().describe("Spend one of the spell's free casts (from character_spell freeUses: Hellish Rebuke, a Magic Initiate spell, Hunter's Mark) instead of a slot, at the spell's own level"),
    }).strict(),
  },
  async input => {
    const { line, playerLine, ...result } = castSpell(currentEncounter, input)
    return reply(playerLine, { ...result, dmLine: line })
  },
)

server.registerTool(
  "character_spell",
  {
    title: "Record or remove a spell on a character's sheet",
    description:
      "Record a spell a character knows or has prepared, or one a species, feat or subclass grants (exact SRD 2024 name); remove: true takes it (and its free casts) off the sheet, e.g. a prepared spell swapped out. A spell on the sheet casts with cast_spell without dmOverride. " +
      "Give ability when it isn't the class's (a Tiefling's Fire Bolt with \"cha\", a Magic Initiate spell): a character with no class spellcasting needs it. " +
      "freeUses adds that many free casts (resource \"Free cast: <spell>\", restored on recharge) spent with cast_spell freeCast. Re-adding a spell replaces its entry.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      spell: z.string().describe('Exact SRD 2024 spell name, e.g. "Hellish Rebuke"'),
      remove: z.literal(true).optional().describe("Remove the spell instead (name only)"),
      ability: abilitySchema.optional().describe("Casting ability for this spell when it isn't the class's"),
      source: z.enum(["species", "class", "subclass", "background", "feat"]).optional().describe("Where the spell came from"),
      freeUses: z.number().int().min(1).max(10).optional().describe("Free casts without a slot, e.g. 1 for Hellish Rebuke"),
      recharge: rechargeSchema.optional().describe("When free casts come back; defaults to longRest"),
    }).strict(),
  },
  async ({ name, remove, ...input }) => {
    const character = loadOrThrow(name)
    if (remove) {
      const { spell, ...rest } = input
      assertRemoveOnly(rest)
      character.removeSpell(spell)
      saveAndSync(character)
      return json({ name: character.name, removed: spell, spells: character.spells })
    }
    const added = addSheetSpell(character, input)
    saveAndSync(character)
    return json({ name: character.name, added, spells: character.spells })
  },
)

server.registerTool(
  "character_set_weapon_masteries",
  {
    title: "Set the weapons a character has mastered",
    description:
      "Replace the list of weapons whose 2024 Weapon Mastery a character can use (exact weapon names, e.g. [\"Longbow\", \"Shortsword\"]; a magic weapon counts as its base weapon). " +
      "encounter_attack and character_attack then name the mastery's effect on a hit (Topple's save DC included) and apply Graze's damage on a miss. Pass [] to clear.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      weapons: z.array(z.string()).max(10).describe("Weapons mastered"),
    }).strict(),
  },
  async ({ name, weapons }) => {
    const character = loadOrThrow(name)
    const masteries = setWeaponMasteries(character, weapons)
    saveAndSync(character)
    return json({ name: character.name, masteries })
  },
)

server.registerTool(
  "character_adjust_gold",
  {
    title: "Adjust a character's gold",
    description:
      "Add or remove gold outside buying, selling and looting: a reward, a fine, a bribe, coins spent in the story, or a correction. A negative amount removes gold and is refused if they don't have enough. Logged as a DM ruling.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      amount: z.number().finite().max(1_000_000).refine(n => n !== 0, "amount can't be 0").describe("Gold to add, or remove if negative; 0.1 is a silver piece"),
      reason: z.string().trim().min(3).describe('Why, e.g. "paid the ferryman" or "sheet correction"'),
    }).strict(),
  },
  async ({ name, amount, reason }) => {
    const character = loadOrThrow(name)
    if (amount > 0) character.addGold(amount)
    else if (!character.spendGold(-amount)) throw new Error(`${character.name} has only ${character.gold} gp, so ${-amount} gp can't be removed.`)
    saveAndSync(character)
    logRuling(`${character.name}'s gold ${amount > 0 ? "+" : ""}${amount} gp: ${reason}`)
    return reply(`${character.name}: ${amount > 0 ? "+" : ""}${amount} gp → ${character.gold} gp`, { name: character.name, gold: character.gold })
  },
)

server.registerTool(
  "character_proficiency",
  {
    title: "Add or remove a proficiency",
    description:
      "Add a skill, tool, weapon or language proficiency a feature grants after creation (e.g. Survival from Survivalist, \"Weaver's Tools\", \"Language: Sylvan\"); use the skill's own name for a skill, so character_ability_check and character_set_expertise find it. " +
      "remove: true removes a proficiency line as it appears on the sheet (and its Expertise), e.g. a placeholder like \"Choose one kind of Gaming Set\" or one granted by mistake.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      proficiency: z.string().trim().min(1).describe('e.g. "Survival", "Weaver\'s Tools", "Language: Sylvan"'),
      remove: z.literal(true).optional().describe("Remove it instead"),
    }).strict(),
  },
  async ({ name, proficiency, remove }) => {
    const character = loadOrThrow(name)
    if (remove) {
      character.removeProficiency(proficiency)
      saveAndSync(character)
      return json({ name: character.name, removed: proficiency, proficiencies: character.proficiencies, expertise: character.expertise ?? [] })
    }
    const added = character.addProficiency(proficiency)
    saveAndSync(character)
    return json({ name: character.name, added, proficiencies: character.proficiencies })
  },
)

server.registerTool(
  "character_end_concentration",
  {
    title: "End a character's concentration",
    description: "End the concentration spell a saved character holds: its duration ran out, they chose to drop it, or something the server doesn't track ended it. Damage, incapacitation, rests and casting another concentration spell already end it.",
    inputSchema: z.object({ name: z.string().describe("Name of the character") }).strict(),
  },
  async ({ name }) => {
    const character = loadOrThrow(name)
    const spell = character.concentration
    character.concentration = undefined
    saveAndSync(character)
    const clearedEffects = spell ? clearSustainedSpellEffect(character.name, spell, { encounter: currentEncounter }) : []
    const suffix = clearedEffects.length ? ` (ended: ${clearedEffects.join(", ")})` : ""
    return reply(
      spell ? `${character.name} stops concentrating on ${spell}${suffix}` : `${character.name} wasn't concentrating on anything`,
      { name: character.name, ended: spell ?? null, ...(clearedEffects.length ? { clearedEffects } : {}) },
    )
  },
)

server.registerTool(
  "encounter_attack",
  {
    title: "Resolve an attack in the current encounter",
    description:
      "Resolve one attack inside the current encounter in a single call: rolls to hit against the target's real AC (with advantage/disadvantage " +
      "from both sides' conditions), rolls damage, and applies it to the target (syncing a saved character's sheet). A saved-character attacker " +
      "passes weapon (exact SRD or homebrew weapon name: its dice, its own +N, its extra damage like 5d10 thunder or 3d6 vs dragon, and STR/DEX/finesse are applied; ability overrides the pick), " +
      "or ability and damageNotation for anything else (no weapon-slot item's bonus applies then, e.g. a spell attack). A monster attacker passes action, an action name from its SRD stat block: attack actions use the " +
      "block's to-hit and damage; save actions (e.g. a breath weapon) have the target roll the save against the action's DC, taking full, half " +
      "or no damage. Multiattack and area effects: call once per attack or per target. A monster result carries actionText, the action's full text: when the line says the hit has an extra effect (a poison save, prone, a grapple), resolve it from that text with character_ability_check/roll_check and the encounter tools. A target in the melee zone counts as within 5 ft " +
      "(Prone advantage, auto-crits on Paralyzed/Unconscious); without zones, pass withinFiveFeet. Turn order is enforced: the attacker must be the combatant whose turn it is, and its Attack action covers its attacks per action (Extra Attack, Multiattack); off its turn it can only use its reaction (asReaction, e.g. an opportunity attack). Returns a roll line to show the player.",
    inputSchema: z.object({
      attacker: z.string().describe("Combatant making the attack"),
      target: z.string().describe("Combatant being attacked"),
      ability: abilitySchema.optional().describe("Saved-character attacker: ability for the attack roll"),
      damageNotation: z.string().optional().describe('Saved-character attacker: damage dice, e.g. "1d8+3"'),
      weapon: z.string().optional().describe('Saved-character attacker: weapon name, e.g. "Rapier" or a homebrew weapon -- replaces damageNotation'),
      proficient: z.boolean().optional().describe("Saved-character attacker: add their proficiency bonus (default true)"),
      action: z.string().optional().describe('Monster attacker: SRD action name, e.g. "Scimitar", "Fire Breath"'),
      advantage: z.boolean().default(false).describe("Extra advantage from the situation (conditions are applied automatically)"),
      disadvantage: z.boolean().default(false).describe("Extra disadvantage from the situation"),
      vulnerable: z.boolean().optional().describe("Override only: omit and the target's own vulnerabilities (stat block) apply per damage type"),
      resistant: z.boolean().optional().describe("Override only: omit and the target's own resistances (stat block, or a saved character's items/traits) apply per damage type"),
      immune: z.boolean().optional().describe("Override only: omit and the target's own immunities (stat block) apply per damage type. A conditional defense (\"from nonmagical weapons\") is reported in the reply, never applied on its own"),
      withinFiveFeet: z.boolean().optional().describe('Whether the attacker is within 5 ft of the target. Given, it wins over the target\'s zone; omitted, a target in the "melee" zone counts as within 5 ft and any other target doesn\'t'),
      cover: z.enum(["half", "three-quarters"]).optional().describe("The target's cover: +2 (half) or +5 (three-quarters) to its AC, and to its Dex save against a save action. A target behind total cover can't be targeted"),
      ...turnRuleSchema,
    }).strict(),
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, playerLine, ...outcome } = attackOnTurn(currentEncounter, input)
    return reply(playerLine, { ...outcome, dmLine: line })
  },
)

server.registerTool(
  "ui_adjust_hp",
  {
    _meta: VIEW_ONLY,
    title: "Adjust a combatant's HP (encounter view)",
    description: "Used by the encounter view's HP buttons; the DM should use encounter_attack, apply_damage or heal instead.",
    inputSchema: z.object({ name: z.string(), delta: z.number().int().describe("Negative for damage, positive for healing") }).strict(),
  },
  async ({ name, delta }) => {
    assertEncounterActive(currentEncounter)
    const combatant = adjustHpInEncounter(currentEncounter, name, delta)
    return reply(hpText(combatant.name, combatant.hp, combatant.maxHp), combatant)
  },
)

server.registerTool(
  "ui_toggle_condition",
  {
    _meta: VIEW_ONLY,
    title: "Toggle a combatant's condition, buff, or debuff (encounter view)",
    description: "Used by the encounter view's status chips; the DM should use add_condition or remove_condition instead.",
    inputSchema: z.object({
      name: z.string(),
      condition: z.string(),
      kind: z.enum(["buff", "debuff"]).optional(),
      roundsRemaining: z.number().int().min(1).max(100).optional(),
    }).strict(),
  },
  async ({ name, condition, kind, roundsRemaining }) => {
    assertEncounterActive(currentEncounter)
    const combatant = toggleConditionInEncounter(currentEncounter, name, condition, { kind, roundsRemaining })
    return reply(conditionsText(combatant.name, combatant.conditions), combatant)
  },
)

server.registerTool(
  "encounter_set_zone",
  {
    title: "Declare a combatant's position in the current encounter",
    description:
      "Declare a combatant's zone (\"melee\"/\"near\"/\"far\") relative to whoever's turn it is right now. Works for any combatant, persisted or ad-hoc -- zone has no Character-side field. encounter_attack treats a target in \"melee\" as within 5 ft of the attacker (Prone advantage, auto-crits on Paralyzed/Unconscious) unless withinFiveFeet is passed OR both combatants have 2D battle-map positions (in which case exact grid distance takes precedence); character_attack ignores zones. A zone persists until re-declared -- it is NOT automatically re-anchored to the new active combatant as turns advance unless a 2D battle map is active, so re-call this both when a combatant's position actually changes AND after the turn moves on to someone else.",
    inputSchema: z.object({
      combatantName: z.string().describe("Name of the combatant in the active encounter"),
      zone: z.enum(["melee", "near", "far"]).describe("The combatant's declared position"),
    }).strict(),
  },
  async ({ combatantName, zone }) => {
    assertEncounterActive(currentEncounter)
    const combatant = currentEncounter.setZone(combatantName, zone)
    return json({ combatantName, zone: combatant.zone })
  },
)

const mapKindSchema = z.enum(["dungeon", "cave", "wilderness"])
const mapSizeSchema = z.enum(["small", "medium", "large"])
const mapThemeSchema = z.enum(["stone", "cavern", "forest", "crypt"])
const aoeShapeSchema = z.enum(["circle", "cone", "line", "cube"])
const mapObjectKindSchema = z.enum(["wall", "door", "pillar", "difficult_terrain", "water", "fire", "trap", "prop", "marker"])

const aoeToolInputSchema = z.object({
  id: z.string().trim().min(1).max(64).optional().describe("Template id (generated if omitted; pass existing id to update or remove)"),
  remove: z.literal(true).optional().describe("Remove the template matching `id`"),
  clear: z.literal(true).optional().describe("Remove all AoE templates from the map"),
  shape: aoeShapeSchema.optional().describe('AoE shape: "circle" (radius = sizeFt), "cone" (5e cone length = sizeFt), "line" (length = sizeFt), or "cube" (side = sizeFt)'),
  label: z.string().trim().min(1).max(60).optional().describe('Short label shown on the map, e.g. "Fireball" or "Burning Hands"'),
  x: z.number().finite().min(0).max(100).optional().describe("Origin X in grid-cell coordinates (e.g. 10.5 for center of col 10, or 10 for grid intersection)"),
  y: z.number().finite().min(0).max(100).optional().describe("Origin Y in grid-cell coordinates"),
  sizeFt: z.number().positive().max(300).optional().describe("Radius (circle), length (cone/line), or side length (cube) in feet"),
  angleDeg: z.number().finite().min(-360).max(360).optional().describe("Direction in degrees for cone/line/cube (0 = east, 90 = south, 180 = west, 270 = north)"),
  widthFt: z.number().positive().max(100).optional().describe("Line width in feet (default 5)"),
  color: z.string().trim().min(3).max(32).optional().describe('Optional CSS color, e.g. "#e05a2b"'),
}).strict()

const fogToolInputSchema = z.object({
  enabled: z.boolean().optional().describe("Turn fog of war on (true) or off (false)"),
  reveal: z.object({
    id: z.string().trim().min(1).max(64).optional(),
    x: z.number().int().min(0).max(100),
    y: z.number().int().min(0).max(100),
    w: z.number().int().min(1).max(100),
    h: z.number().int().min(1).max(100),
  }).strict().optional().describe("Reveal a rectangular cell area"),
  revealPartyRadiusFt: z.number().int().min(5).max(120).optional().describe("Reveal a square radius in feet around each placed party member"),
  removeId: z.string().trim().min(1).max(64).optional().describe("Hide/remove a previously revealed fog rectangle by id"),
  clear: z.literal(true).optional().describe("Clear all revealed rectangles (re-shroud the map)"),
}).strict()

server.registerTool(
  "encounter_generate_map",
  {
    title: "Generate a procedural 2D battle map for the current encounter",
    description:
      "Generate a deterministic procedural SVG battle map (dungeon, cave, or wilderness) for the active encounter and optionally auto-place combatants onto walkable, non-overlapping floor squares (party vs enemies). Once tokens are placed on the map, encounter_attack automatically derives withinFiveFeet from exact edge-to-edge token distance, and zones stay synced on moves and turn changes.",
    inputSchema: z.object({
      kind: mapKindSchema.default("dungeon").describe('Map layout: "dungeon" (rooms + corridors), "cave" (organic cavern), or "wilderness" (open ground + terrain blobs)'),
      size: mapSizeSchema.default("small").describe('"small" (20x15), "medium" (30x22), or "large" (40x30) grid squares'),
      theme: mapThemeSchema.optional().describe('Palette override: "stone", "cavern", "forest", or "crypt" (defaults from kind)'),
      seed: z.string().trim().min(1).max(64).optional().describe("Optional seed for reproducible generation; random if omitted"),
      complexity: z.number().min(0).max(1).default(0.5).describe("Feature/room density from 0 to 1 (default 0.5)"),
      gridScale: z.number().int().min(1).max(100).default(5).describe("Feet per grid square (standard D&D 5e = 5)"),
      autoPlace: z.boolean().default(true).describe("Auto-place combatants onto walkable floor cells (party and enemies separated)"),
      fogEnabled: z.boolean().default(false).describe("Start with fog of war enabled (revealing around placed party tokens)"),
      revealPartyRadiusFt: z.number().int().min(5).max(120).default(30).describe("Initial reveal radius in feet around each party token when fogEnabled is true"),
    }).strict(),
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = generateEncounterMap(currentEncounter, input)
    return reply(line, result)
  },
)

server.registerTool(
  "encounter_move_token",
  {
    title: "Place or move a combatant token on the battle map",
    description:
      "Place or move a combatant's token to grid cell (x, y) (0-indexed top-left cell of its footprint; Large occupies 2x2, Huge 3x3). Returns feet moved, exact edge-to-edge distances to all other placed combatants, and any AoE templates the token now stands inside.",
    inputSchema: z.object({
      combatantName: z.string().describe("Name of the combatant in the active encounter"),
      x: z.number().int().min(0).max(100).describe("Target grid column (0-indexed from left)"),
      y: z.number().int().min(0).max(100).describe("Target grid row (0-indexed from top)"),
    }).strict(),
  },
  async ({ combatantName, x, y }) => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = moveTokenInEncounter(currentEncounter, combatantName, x, y)
    return reply(line, result)
  },
)

server.registerTool(
  "encounter_aoe",
  {
    title: "Place, update, or remove an AoE template on the battle map",
    description:
      "Place or update an Area of Effect template (circle, 5e cone, line, or cube) on the active battle map and immediately return every placed combatant whose size footprint overlaps it (so you know exact targets for cast_spell or encounter_attack). Pass remove: true with id to delete one, or clear: true to remove all.",
    inputSchema: aoeToolInputSchema,
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = updateEncounterAoe(currentEncounter, input)
    return reply(line, result)
  },
)

server.registerTool(
  "encounter_map_object",
  {
    title: "Place, update, or remove a tactical map object",
    description:
      "Add, update, or remove a tactical terrain feature or marker on the active battle map (door, pillar, difficult_terrain, water, fire, trap, wall, prop, marker).",
    inputSchema: z.object({
      id: z.string().trim().min(1).max(64).optional().describe("Object id (generated if omitted; pass existing id to update or remove)"),
      remove: z.literal(true).optional().describe("Remove the map object matching `id`"),
      kind: mapObjectKindSchema.optional().describe("Object type"),
      label: z.string().trim().min(1).max(60).optional().describe('Optional label, e.g. "Locked Door" or "Brazier"'),
      x: z.number().int().min(0).max(100).optional().describe("Top-left grid column"),
      y: z.number().int().min(0).max(100).optional().describe("Top-left grid row"),
      widthCells: z.number().int().min(1).max(20).optional().describe("Width in grid squares (default 1)"),
      heightCells: z.number().int().min(1).max(20).optional().describe("Height in grid squares (default 1)"),
      color: z.string().trim().min(3).max(32).optional().describe("Optional CSS color"),
    }).strict(),
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = updateEncounterMapObject(currentEncounter, input)
    return reply(line, result)
  },
)

server.registerTool(
  "encounter_fog",
  {
    title: "Manage fog of war on the battle map",
    description:
      "Toggle fog of war, reveal a rectangular region of grid cells, reveal a radius around all placed party tokens, remove a revealed region, or clear all reveals.",
    inputSchema: fogToolInputSchema,
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = updateEncounterFog(currentEncounter, input)
    return reply(line, result)
  },
)

server.registerTool(
  "encounter_reveal_intel",
  {
    title: "Reveal studied or observed enemy intel on the Battle Map",
    description:
      "Unlock hidden enemy details onto the player's immersive Battle Map inspect tooltip after a successful Study action (Arcana/Nature/Religion/History/Medicine check), class feature (e.g. Know Your Enemy), or clear in-play discovery. Exact AC, speed, damage defenses, special traits, full action list, extra visible gear, or a custom Study note can each be revealed individually.",
    inputSchema: z.object({
      name: z.string().trim().min(1).describe("Combatant name in the active encounter"),
      exactAc: z.boolean().optional().describe("Reveal the combatant's exact Armor Class"),
      exactSpeed: z.boolean().optional().describe("Reveal the combatant's full movement speed(s)"),
      defenses: z.boolean().optional().describe("Reveal stat-block damage resistances, immunities, and vulnerabilities (or confirm none)"),
      traits: z.boolean().optional().describe("Reveal stat-block special abilities and reactions"),
      actions: z.boolean().optional().describe("Reveal all stat-block action names"),
      visibleGear: z.array(z.string().trim().min(1).max(60)).max(12).optional().describe("Append observable gear/weapon items to the tooltip"),
      note: z.string().trim().min(1).max(240).optional().describe("Append a short lore or tactical note unlocked by Study"),
    }).strict(),
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = revealCombatantIntel(currentEncounter, input)
    return reply(line, result)
  },
)

/* -- App-only battle map tools (called by ui/encounter.html, hidden from the model) -- */

server.registerTool(
  "ui_get_battle_map",
  {
    _meta: VIEW_ONLY,
    title: "Fetch full battle map state and SVG (encounter view)",
    description: "Used by the encounter view to load encounter state, procedural SVG background, and AoE hit lists without adding SVG XML to model context. Pass sinceVersion for fast unchanged polling.",
    inputSchema: z.object({
      sinceVersion: z.number().int().optional().describe("Previous encounter version (-1 when no fight was active); returns { unchanged: true } when identical"),
    }).strict(),
  },
  async ({ sinceVersion }) => {
    if (!currentEncounter) {
      const recap = loadLastEncounterRecap()
      if (recap) {
        const recapVersion = -1000 - ((Math.floor(Date.parse(recap.endedAt) / 1000) % 1000000) + (recap.snapshot.version ?? 0))
        if (sinceVersion !== undefined && sinceVersion === recapVersion) {
          return json({ unchanged: true, version: recapVersion })
        }
        const { snapshot, ...meta } = recap
        return json({ ...buildBattleMapAppPayload(Encounter.fromJSON(snapshot), { recap: meta }), version: recapVersion })
      }
      if (sinceVersion === -1) return json({ unchanged: true, version: -1 })
      return json({ encounter: null, mapSvg: null, aoeHits: {}, version: -1 })
    }
    if (sinceVersion !== undefined && sinceVersion === currentEncounter.version) {
      return json({ unchanged: true, version: currentEncounter.version })
    }
    return json({ ...buildBattleMapAppPayload(currentEncounter), version: currentEncounter.version })
  },
)

server.registerTool(
  "ui_generate_map",
  {
    _meta: VIEW_ONLY,
    title: "Generate a battle map (encounter view)",
    description: "Used by the encounter view's map generator toolbar.",
    inputSchema: z.object({
      kind: mapKindSchema.default("dungeon"),
      size: mapSizeSchema.default("small"),
      theme: mapThemeSchema.optional(),
      seed: z.string().trim().min(1).max(64).optional(),
      fogEnabled: z.boolean().optional(),
    }).strict(),
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = generateEncounterMap(currentEncounter, { ...input, autoPlace: true })
    return reply(line, result)
  },
)

server.registerTool(
  "ui_move_token",
  {
    _meta: VIEW_ONLY,
    title: "Move a combatant token (encounter view)",
    description: "Used by the encounter view's drag-and-drop battle map.",
    inputSchema: z.object({
      name: z.string(),
      x: z.number().int().min(0).max(100),
      y: z.number().int().min(0).max(100),
    }).strict(),
  },
  async ({ name, x, y }) => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = moveTokenInEncounter(currentEncounter, name, x, y)
    return reply(line, result)
  },
)

server.registerTool(
  "ui_aoe",
  {
    _meta: VIEW_ONLY,
    title: "Manage AoE template (encounter view)",
    description: "Used by the encounter view's AoE placement toolbar.",
    inputSchema: aoeToolInputSchema,
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = updateEncounterAoe(currentEncounter, input)
    return reply(line, result)
  },
)

server.registerTool(
  "ui_fog",
  {
    _meta: VIEW_ONLY,
    title: "Manage fog of war (encounter view)",
    description: "Used by the encounter view's fog toolbar.",
    inputSchema: fogToolInputSchema,
  },
  async input => {
    assertEncounterActive(currentEncounter)
    const { line, ...result } = updateEncounterFog(currentEncounter, input)
    return reply(line, result)
  },
)

server.registerTool(
  "end_encounter",
  {
    title: "End the current encounter",
    description:
      "End the current encounter, awarding XP from defeated combatants, split evenly (rounded down) among surviving persisted characters (down ones, at 0 HP but alive, included). partyDefeated: true means every party member is down: follow its guidance. If a campaign is active: also sets lastSeen on any campaign NPC that fell in the fight (hp <= 0, matched by combatant name -- a baseline fate note, not a substitute for a richer upsert_npc call), and appends a baseline log entry naming XP earned, survivors, any fallen party members, and defeated enemies -- also not a substitute for a richer add_log_entry call describing how the fight actually went. chaosDelta (+1 if the fight went badly for the party, -1 if they controlled it) and logText (how the fight actually went) save the set_campaign chaos and add_log_entry calls. " +
      "spoils: true rolls the fight's treasure from its difficulty (medium a pocket, hard a stash, deadly a hoard; easier fights leave none) and " +
      "returns a line to show the player; don't also call generate_hoard for the same fight.",
    inputSchema: z.object({
      spoils: z.boolean().default(false).describe("Roll the fight's treasure from its difficulty, as generate_hoard does"),
      spoilsTo: z.string().optional().describe("With spoils: the saved character who takes the coins, valuables and items"),
      chaosDelta: z.union([z.literal(-1), z.literal(1)]).optional().describe("Change the campaign's chaos by this (kept within 1-9): +1 if the party lost control, -1 if they held it"),
      logText: z.string().trim().min(1).optional().describe("A campaign log entry on how the fight went, added after the baseline one"),
    }).strict(),
  },
  async ({ spoils: rollSpoils, spoilsTo, chaosDelta, logText }) => {
    assertEncounterActive(currentEncounter)
    const encounter = currentEncounter
    // Load the campaign before paying anyone: a corrupt campaign file must fail before any XP is written, and
    // clearing the encounter before any XP is saved means a later failure can't be retried into a second payout.
    const campaign = campaignExists() ? loadCampaign() : null
    if (!campaign && (chaosDelta !== undefined || logText)) throw new Error("chaosDelta and logText need an active campaign.")
    const { total, xpEach, survivors: survivingCharacters, down, partyDefeated, readyToLevel, spoils } = endEncounterRewards(encounter, {
      partyMembers: campaign?.partyMembers,
      beforeSave: () => (currentEncounter = null),
      spoils: rollSpoils,
      spoilsTo,
      recentValuables: rollSpoils ? loadRecentPicks().valuables : undefined,
    })
    if (spoils?.hoard) rememberPicks(valuablePicks(spoils.hoard))

    const isPartyFn = partyCombatantFilter(encounter, campaign?.partyMembers)
    const isEnemyFn = encounter.enemyFilter(isPartyFn)
    const defeatedEnemies = encounter.combatants.filter(c => isEnemyFn(c) && c.hp <= 0).map(c => c.name)
    saveLastEncounterRecap(encounter, {
      totalXPEarned: total,
      xpPerSurvivor: xpEach,
      partyDefeated,
      defeatedEnemies,
    })

    // Expire combat-duration buffs/debuffs (<= 10 min like Shield of Faith, Bless, Sleep, Dodging, Vexed)
    // while preserving long-duration exploration buffs (Mage Armor, Aid, Hex, Hunter's Mark, Barkskin).
    const partyNames = campaign?.partyMembers ?? encounter.combatants.filter(c => c.isPersistedCharacter).map(c => c.name)
    const expiredEffects = expireTemporaryEffects({ maxDurationMinutes: 10, endCombat: true, partyMembers: partyNames })

    let defeatedNPCs: string[] = []
    let notes = {}
    if (campaign) {
      defeatedNPCs = markDefeatedNPCs(encounter, campaign)
      campaign.addLogEntry(endEncounterLogText(encounter, total, defeatedNPCs, partyCombatantFilter(encounter, campaign.partyMembers)))
      notes = endEncounterNotes(campaign, { chaosDelta, logText })
      saveCampaign(campaign)
    }

    const data = {
      totalXPEarned: total,
      xpPerSurvivor: xpEach,
      survivingCharacters,
      ...(down.length > 0 ? { down } : {}),
      ...(partyDefeated ? { partyDefeated, guidance: PARTY_DEFEATED_GUIDANCE } : {}),
      defeatedNPCs,
      ...(expiredEffects.length > 0 ? { expiredEffects } : {}),
      ...(readyToLevel.length > 0 ? { readyToLevel } : {}),
      ...(spoils ? { spoils } : {}),
      ...notes,
    }
    return spoils?.hoard ? reply(hoardLine(spoils.hoard, spoilsTo), data) : json(data)
  },
)

server.registerTool(
  "award_xp",
  {
    title: "Award XP for a non-combat win",
    description:
      "Award XP for a win that wasn't a fight: sneaking or talking past a fight, a quest milestone, an important discovery, a hard " +
      "social win. Give difficulty to pay each character their own level's XP threshold for an encounter of that difficulty " +
      "(2014 DMG table, as suggest_encounter_difficulty) -- a bypassed fight pays what winning it would -- or a fixed amount each. " +
      "Omit names to award the whole campaign party. Logs the award with its reason. readyToLevel in the reply means offer level_up_character.",
    inputSchema: z.object({
      names: z.array(z.string()).optional().describe("Characters to award; omit for every campaign party member"),
      difficulty: z.enum(["easy", "medium", "hard", "deadly"]).optional().describe("Pay the XP an encounter of this difficulty is worth at each character's level"),
      amount: z.number().int().positive().optional().describe("Fixed XP each character gains, instead of difficulty"),
      reason: z.string().describe('What they did to earn it, for the campaign log, e.g. "slipped past the ice-house guards"'),
    }).strict(),
  },
  async ({ names, difficulty, amount, reason }) => {
    const campaign = campaignExists() ? loadCampaign() : null
    const result = awardXP(campaign, { names, difficulty, amount, reason })
    if (campaign) saveCampaign(campaign)
    const line = result.awards
      .map(a => `${a.name} +${a.xpGained} XP (${a.xp} total)${a.readyToLevel ? ", ready to level up" : ""}`)
      .join("; ")
    return reply(line, result)
  },
)

server.registerTool(
  "discard_encounter",
  {
    title: "Discard the current encounter",
    description:
      "Discard the active encounter without awarding XP or otherwise resolving it -- for correcting a mistake (wrong combatants, a bad start_encounter call), not for ending a real fight. Use end_encounter instead when combat actually concluded.",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    assertEncounterActive(currentEncounter)
    currentEncounter = null
    return json({ discarded: true })
  },
)

server.registerTool(
  "suggest_encounter_difficulty",
  {
    title: "Suggest an encounter's difficulty",
    description:
      "Estimate an encounter's difficulty (trivial/easy/medium/hard/deadly) for a party against a set of monsters, using the standard D&D 5e (2014 DMG) XP-budget tables. Standalone -- doesn't require an active encounter, so it's usable before calling start_encounter. Omit partyLevels to derive it from the active campaign's partyMembers instead -- throws if there's no active campaign, or if none of partyMembers resolves to a saved character with a level set.",
    inputSchema: z.object({
      partyLevels: z
        .array(z.number().int())
        .min(1)
        .optional()
        .describe("Each party member's level, e.g. [3, 3, 3, 4]. Omit to derive from the active campaign's partyMembers."),
      monsters: z
        .array(
          z.object({
            name: z.string().describe('SRD monster name, e.g. "Goblin"'),
            count: z.number().int().min(1).max(100).describe("How many of this monster"),
          }),
        )
        .describe("Monsters in the encounter"),
    }).strict(),
  },
  async ({ partyLevels, monsters }) => {
    const resolvedPartyLevels = partyLevels ?? resolvePartyLevels(loadCampaign())
    const monsterXPs = monsters.flatMap(({ name, count }) => {
      const monster = findMonsterExact(name) as { xp: number }
      return Array(count).fill(monster.xp)
    })
    const result = suggestEncounterDifficulty(resolvedPartyLevels, monsterXPs)
    return json(result)
  },
)

server.registerTool(
  "roll_encounter",
  {
    title: "Roll a random encounter",
    description:
      "Roll a fight instead of choosing one: the dice pick the difficulty (unless you pass one), the group size and a monster that lands exactly on that difficulty for the party (2014 DMG XP math, same as suggest_encounter_difficulty); a deadly group stays under 1.5x the party's deadly threshold. " +
      "Without type it draws from what wanders there: the location's wanderers, else the active campaign's (anything, if none fits the party). Pass type (an SRD monster type such as undead, beast, humanoid, fiend) only when the place calls for something else. Only suggests -- start_encounter runs it. Omit partyLevels to use the active campaign's party.",
    inputSchema: z.object({
      partyLevels: z.array(z.number().int()).min(1).optional().describe("Each party member's level. Omit to derive from the active campaign's partyMembers."),
      difficulty: z.enum(["easy", "medium", "hard", "deadly"]).optional().describe("Omit to let the dice decide"),
      type: z.string().optional().describe("SRD monster type to draw from, e.g. undead; overrides the wanderers"),
      location: z.string().optional().describe("Campaign location the party is in, to use its wanderers"),
    }).strict(),
  },
  async ({ partyLevels, difficulty, type, location }) => {
    const campaign = campaignExists() ? loadCampaign() : null
    if (location !== undefined && !campaign) throw new Error("location needs an active campaign.")
    const wanderers = campaign ? wanderersFor(campaign, location) : undefined
    const result = rollEncounter(partyLevels ?? resolvePartyLevels(loadCampaign()), { difficulty, type, wanderers, capDeadly: true })
    return reply(`Encounter (${result.difficultyRolled ? "rolled: " : ""}${result.difficulty}): ${result.count} × ${result.monster}`, result)
  },
)

server.registerTool(
  "encounter_check",
  {
    title: "Check for a wandering encounter",
    description:
      "Roll what the road (or dungeon, or rest) brings, instead of deciding. Call it at fixed moments only -- each travel watch, each dungeon exploration turn, " +
      "a rest, or right after a loud or reckless action -- never in combat or mid-conversation, and never because the player asks for a fight. " +
      "A d20 against the campaign's encounter clock (tempo: set_campaign tempo) decides whether it's a fight: the chance rises with each quiet check and drops after a fight. " +
      "On a fight it rolls a lighter-than-planned group from what wanders there (the location's wanderers, else the campaign's, else anything), a 2d6 reaction and a distance: play the reaction, " +
      "and when signsFirst is true narrate tracks, a sound or a distant sighting before the creatures are in reach, so the party can choose. Run the fight with start_encounter. Pass type only when the place calls for something else. " +
      "Otherwise a d8 picks what turns up: quiet, tracks (traces of tracksOf -- the next fight is those creatures), a hazard or a discovery (build the scene from prompt; " +
      "a discovery's treasure comes from generate_hoard only when searched; a discovery's leadsTo, now and then, names a library place or quest hook it points toward), a stranger (voice them; upsert_npc if they matter; now and then loreNpc, a library NPC, instead of a rolled one), or a story thread: an active threat " +
      "escalates a stage, reaches its climax, or -- when none is left -- a successor threat is added to the campaign; a threat held back (moved within the last checks, or already this session) gives a gathering thread instead (at most twice per stage), and after that, or once every threat has climaxed, the thread is quiet. Play every result; none is filler. " +
      "Wanderers carry only what loot_creature finds on the bodies; if the party sneaks or talks past one, award_xp. Every call changes the campaign, so never reroll.",
    inputSchema: z.object({
      partyLevels: z.array(z.number().int()).min(1).optional().describe("Each party member's level. Omit to derive from the active campaign's partyMembers."),
      type: z.string().optional().describe("SRD monster type, only when the place calls for something other than its wanderers, e.g. undead in a crypt"),
      location: z.string().optional().describe("Campaign location the party is in, to use its wanderers"),
    }).strict(),
  },
  async ({ partyLevels, type, location }) => {
    const recent = loadRecentPicks()
    const result = withCampaign(campaign => runEncounterCheck(campaign, partyLevels ?? resolvePartyLevels(campaign), { type, location, recent }))
    // Remembered only once the campaign has saved, so a failed check doesn't use up a row.
    rememberPicks(encounterCheckPicks(result))
    return reply(encounterCheckLine(result), withoutPicks(result))
  },
)

server.registerTool(
  "set_campaign",
  {
    title: "Set the campaign's session-zero answers and pacing",
    description:
      "Change the active campaign's settings; omitted ones keep their value, and the reply shows them all. " +
      "stakes, lines, veils: session zero -- how dark and lethal it runs (in the player's words), lines (never appear) and veils (happen off-screen). " +
      `An entry naming a content topic (${TOPIC_IDS}) is kept as that topic, which the generators obey (a line's rows are never rolled, a veil's come back offscreen: true); anything else is free text for you to honor. ` +
      "Called with no arguments at all, it asks the player for stakes, lines and veils through a form where the client supports that; otherwise it says to ask in chat. " +
      "tempo: how encounter_check paces wandering fights -- steady (default; rarely long gaps, never back-to-back), gentle (fewer fights, longer breathers), swingy (same average, streaky). Ask at session zero; change it only when the player asks. The danger counter carries over; the change is logged. " +
      "chaos, 1-9 (default 5): the percent chance an oracle roll also triggers a random event; at the end of a scene or fight raise it by 1 if things slipped out of the party's control, lower it by 1 if they held it. It affects only the oracle. " +
      "mcguffinChance, 0-1 (default 0.5): the chance each new arc gets a MacGuffin. " +
      "setting: optional campaign setting/region label shown in get_campaign (e.g. \"Forgotten Realms — Sword Coast\"); pass \"\" to clear.",
    inputSchema: z.object({
      stakes: z.string().optional().describe('The player\'s answer on darkness and lethality, e.g. "gritty; character death is on the table"'),
      lines: z.array(z.string()).optional().describe("Content that must never appear: content topics or free text"),
      veils: z.array(z.string()).optional().describe("Content that may happen, but off-screen: content topics or free text"),
      tempo: z.enum(TEMPOS).optional().describe("steady, gentle or swingy"),
      chaos: z.number().int().min(1).max(9).optional().describe("New chaos (absolute): 1 calm, 5 default, 9 spiralling"),
      mcguffinChance: z.number().min(0).max(1).optional().describe("Chance a new arc gets a MacGuffin"),
      setting: z.string().max(160).optional().describe('Campaign setting / region, e.g. "Forgotten Realms — Sword Coast". Pass "" to clear.'),
    }).strict(),
  },
  async ({ stakes, lines, veils, tempo, chaos, mcguffinChance, setting }) => {
    let campaign = loadCampaign()
    let answers: { stakes?: string; lines?: string[]; veils?: string[] } = { stakes, lines, veils }
    if ([stakes, lines, veils, tempo, chaos, mcguffinChance, setting].every(v => v === undefined)) {
      const asked = await askStakes()
      if (!asked) {
        return json({
          asked: false,
          next: "Ask the player in chat how dark and lethal they want the campaign (is character death on the table? how graphic?) and for any lines/veils, then call set_campaign again with their answers.",
        })
      }
      answers = asked
      // The form can stay open a while; reload so changes made meanwhile aren't overwritten.
      // By name: switch_campaign may have run meanwhile, since this tool skips the call queue.
      campaign = loadCampaignNamed(campaign.name)
    }
    campaign.setStakes(answers)
    if (tempo !== undefined) campaign.setTempo(tempo)
    if (chaos !== undefined) campaign.setChaos(chaos)
    if (mcguffinChance !== undefined) campaign.setMcGuffinChance(mcguffinChance)
    if (setting !== undefined) campaign.setSetting(setting)
    saveCampaign(campaign, false)
    return json({
      ...(campaign.setting ? { setting: campaign.setting } : {}),
      stakes: campaign.stakes,
      linesAndVeils: campaign.linesAndVeils,
      encounterClock: encounterClockView(campaign.encounterClock ?? newClock()),
      chaos: campaign.chaos ?? DEFAULT_CHAOS,
      mcguffinChance: campaign.mcguffinChance ?? DEFAULT_MCGUFFIN_CHANCE,
    })
  },
)

server.registerTool(
  "roll_npc",
  {
    title: "Roll a random NPC",
    description:
      "Roll a stranger instead of inventing one: a name, an occupation, something they want, a manner of speaking, a quirk, a virtue, a flaw, a temperament, a look, how hard they chase the want (drive), their mood right now, and how they react when attacked, bribed, threatened, betrayed or flattered. Voice the manner, don't quote it; let the flaw show in what they do; open with the mood and the look; when the party applies pressure, play the rolled reaction. The rolled name is DM-only until they introduce themselves or someone names them in-scene -- refer to them by their look or occupation until then. For a walk-on extra, the look and manner are enough. If they matter beyond this scene, upsert_npc them (the want makes a good motive; pass nameKnown: false and an observable alias if they haven't given their name yet).",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    const npc = rollNPC(Math.random, loadRecentPicks(), campaignExists() ? loadCampaign().namesInPlay() : [])
    // Only the variety store: the NPC itself is a suggestion, saved nowhere.
    rememberPicks(npcPicks(npc))
    return reply(`${npc.name}, ${npc.occupation}`, npc)
  },
)

/* -- Reference Lookups (SRD rules + lore library) -- */

server.registerTool(
  "srd_lookup",
  {
    title: "Look up an SRD rules entry",
    description:
      "Look up a D&D 5e SRD entry by name (typos and partial names are tolerated); homebrew (added with homebrew_add) is included, marked homebrew: true, and always comes back in the raw 2014 shape. Categories: monster and condition (2014 data); " +
      "class, subclass, species, background, feat, weapon (with damage dice), armor, spell (2024 data); equipment and magic_item (both -- " +
      "2024 by default; 2024 equipment is general gear such as tools and packs, while 2014 equipment also covers weapons and armor). " +
      "A monster comes back as a compact stat block (AC, HP, speed, ability scores, attacks with to-hit/damage/save DC); pass " +
      'detail: "full" for the raw entry with every ability\'s text.',
    inputSchema: z.object({
      category: z.enum(SRD_CATEGORIES).describe("What kind of entry"),
      name: z.string().describe('Entry name, e.g. "Goblin", "Fireball", "Champion"'),
      ruleset: z.enum(["2014", "2024"]).optional().describe("Which SRD edition; defaults to the one cached for the category (2024 where both exist)"),
      detail: z.enum(["brief", "full"]).default("brief").describe("Monsters only: compact stat block (brief) or the raw entry (full)"),
    }).strict(),
  },
  async ({ category, name, ruleset, detail }) => json(srdLookup(category, name, ruleset, detail)),
)

server.registerTool(
  "srd_list",
  {
    title: "List SRD entries in a category",
    description:
      "List the names in one SRD category (same categories and ruleset defaults as srd_lookup), homebrew included. Monsters include challenge rating; magic items include rarity; homebrew monsters, equipment and magic items are marked homebrew: true. Paged: total tells you how many there are.",
    inputSchema: z.object({
      category: z.enum(SRD_CATEGORIES).describe("What kind of entry"),
      ruleset: z.enum(["2014", "2024"]).optional().describe("Which SRD edition; defaults as in srd_lookup"),
      limit: z.number().int().min(1).max(500).default(100).describe("Max entries to return"),
      offset: z.number().int().min(0).default(0).describe("Entries to skip (for the next page, add limit)"),
    }).strict(),
  },
  async ({ category, ruleset, limit, offset }) => json(srdList(category, ruleset, limit, offset)),
)

const HOMEBREW_TOOLS: Array<{ kind: HomebrewKind; schema: z.AnyZodObject; unlocks: string }> = [
  { kind: "monster", schema: monsterInput, unlocks: "start_encounter, encounter_attack (its attacks and save actions), loot_creature, roll_encounter, suggest_encounter_difficulty, srd_lookup and srd_list all use it" },
  { kind: "weapon", schema: weaponInput, unlocks: "character_attack and encounter_attack with weapon roll its damage and extra_damage, and it shows up in lookups, shops and loot; with a rarity it's a magic weapon" },
  { kind: "armor", schema: armorInput, unlocks: "srd_lookup armor finds it when it has armor_class (on a base_armor or picked per copy, it is found like SRD magic armor: srd_lookup magic_item, or equipment without a rarity); equipping it sets AC from its armor_class, its base_armor's AC, or (with neither) the baseArmor picked per copy in character_item; with a rarity it's magic armor, and a magic +N goes in mechanics.acBonus" },
  { kind: "item", schema: itemInput, unlocks: "with a rarity it's a magic item (generate_loot, srd_lookup magic_item); without one it's mundane gear (shops, sell_item, srd_lookup equipment). Weapons and armor have their own tools" },
  { kind: "subclass", schema: subclassInput, unlocks: "level_up_character takes it as subclass at the class's subclass level and lists its features in newLevelFeatures at each level they're gained; srd_lookup/srd_list subclass show it (2024 rules only). Features stay text: record them with character_trait, and track uses with character_resource" },
  { kind: "species", schema: speciesInput, unlocks: "create_character_from_srd takes it as species (speed from its Speed trait, HP from a \"Hit Point maximum increases by\" trait, its other traits listed on the sheet), level_up_character adds its per-level HP, start_encounter reads its size; srd_lookup/srd_list species show it (2024 rules only). Other traits stay text for the DM" },
  { kind: "background", schema: backgroundInput, unlocks: "create_character_from_srd takes it as background (its ability score choices, skills, tool, origin feat and A/B equipment, like an SRD background); srd_lookup/srd_list background show it (2024 rules only)" },
  { kind: "feat", schema: featInput, unlocks: "level_up_character and create_character_from_srd recognize it (including half-feat +1 ability increases parsed from benefits); srd_lookup/srd_list feat and Party Sheet tooltips show it (2024 rules only)" },
  { kind: "spell", schema: spellInput, unlocks: "character_spell, cast_spell (attack roll, save DC, damage dice & upcasting), rollSpells, srd_lookup/srd_list spell, and Party Sheet tooltips all use it (2024 rules only)" },
  { kind: "trap", schema: trapInput, unlocks: "srd_lookup/srd_list trap serves its trigger, effect, detect/disarm DCs, and level scaling for DM dungeon encounters" },
  { kind: "hazard", schema: hazardInput, unlocks: "srd_lookup/srd_list hazard serves its severity, save DC/effect, and scaling for DM exploration & combat encounters" },
  { kind: "glossary", schema: glossaryInput, unlocks: "lore_list/lore_find glossary serves canonical setting/lore entries (e.g. Forgotten Realms figures, places, and factions)" },
]

server.registerTool(
  "homebrew_add",
  {
    title: "Add a homebrew monster, weapon, armor, item, subclass, species, background, feat or spell",
    description:
      "Save a homebrew entry the player shared (an image, pasted text or a page) so it plays like SRD content. Transcribe it into entry " +
      "(monster, weapon, armor and item in the raw 2014 SRD shape and usable under both rulesets; subclass, species, background, feat and spell in the 2024 SRD shape; " +
      'srd_lookup with detail "full" on a similar SRD entry shows one), SHOW the transcription to the player, and call this only after they approve it. ' +
      "Every field is checked for its kind, and a bad one is named in the error. Special traits stay text: apply them by hand in play. An SRD name is refused; an existing homebrew name needs replace. What each kind unlocks: " +
      HOMEBREW_TOOLS.map(t => `${t.kind} -- ${t.unlocks} (fields: ${Object.keys(t.schema.shape).join(", ")})`).join(". "),
    inputSchema: z.object({
      kind: z.enum(HOMEBREW_KINDS).describe("monster, weapon, armor, item, subclass, species, background, feat or spell"),
      entry: z.record(z.string(), z.unknown()).describe("The transcribed entry, in its kind's SRD shape"),
      replace: z.boolean().default(false).describe("Overwrite an existing homebrew entry with the same name"),
    }).strict(),
  },
  async ({ kind, entry, replace }) => {
    if (replace && kind === "monster") assertMonsterNotInEncounter(currentEncounter, String(entry.name))
    const { entry: saved, replaced } = addHomebrew(kind, entry, replace === true)
    const e = saved as { name: string; level?: number; type?: string; school?: { name: string }; challenge_rating?: number; armor_class?: Array<{ value: number }>; hit_points?: number; rarity?: { name: string }; subclass_of?: { name: string } }
    const detail =
      kind === "monster"
        ? ` (CR ${e.challenge_rating}, AC ${e.armor_class?.[0]?.value}, ${e.hit_points} HP)`
        : kind === "spell"
          ? ` (${e.level === 0 ? "Cantrip" : `Level ${e.level}`} ${e.school?.name ?? ""})`
          : kind === "feat"
            ? ` (${e.type ?? "Feat"})`
            : e.subclass_of
              ? ` (${e.subclass_of.name})`
              : e.rarity
                ? ` (${e.rarity.name})`
                : ""
    return reply(`${replaced ? "Replaced" : "Saved"} homebrew ${kind}: ${e.name}${detail}`, { name: e.name, index: saved.index, replaced })
  },
)

server.registerTool(
  "remove_homebrew",
  {
    title: "Remove a homebrew entry",
    description: "Delete a homebrew monster, weapon, armor, item, subclass, species, background, feat or spell added with homebrew_add. Refused for a monster that's in the active encounter, or a subclass, species or background a saved character has.",
    inputSchema: z.object({
      kind: z.enum(HOMEBREW_KINDS).describe("monster, weapon, armor, item, subclass, species, background, feat or spell"),
      name: z.string().describe("Name of the homebrew entry"),
    }).strict(),
  },
  async ({ kind, name }) => {
    if (kind === "monster") assertMonsterNotInEncounter(currentEncounter, name)
    removeHomebrew(kind, name)
    return reply(`Removed homebrew ${kind}: ${name}`, { kind, name, removed: true })
  },
)

server.registerTool(
  "lore_list",
  {
    title: "Browse the lore library",
    description:
      "Browse the hand-authored lore library, one page at a time: names plus a one-sentence summary. Kinds: npc, location, quest_hook, " +
      "bbeg (villains and calamities, with GM-only true goals and escalation stages), campaign_seed (premises to start a campaign from -- " +
      "pass a seed's name as start_campaign's seedId), glossary (local canonical setting/lore glossary entries). These are reusable templates, separate from the live campaign: to bring an NPC or " +
      "location into the story, add it with upsert_npc/upsert_location.",
    inputSchema: z.object({
      kind: z.enum(LORE_KINDS).describe("Which part of the library"),
      limit: z.number().int().min(1).max(100).default(20).describe("Entries per page"),
      offset: z.number().int().min(0).default(0).describe("Entries to skip (for the next page, add limit)"),
    }).strict(),
  },
  async ({ kind, limit, offset }) => json(loreList(kind, limit, offset)),
)

server.registerTool(
  "lore_find",
  {
    title: "Look up a lore library entry",
    description: "Return one lore library entry in full, by name (or by id for a campaign_seed). Typos and partial names are tolerated.",
    inputSchema: z.object({
      kind: z.enum(LORE_KINDS).describe("Which part of the library"),
      name: z.string().describe("Entry name (or campaign seed id)"),
    }).strict(),
  },
  async ({ kind, name }) => json(loreFind(kind, name)),
)

server.registerTool(
  "lore_seed_choices",
  {
    title: "Offer the player random campaign premises",
    description:
      "Pick `count` (default 5) different campaign seeds at random and ask the player to choose one, through a form where the client supports it. Returns the chosen seedId to pass to start_campaign, or, if the player can't or doesn't pick, the choices' ids and teasers to read out in chat. Call again for a fresh set. " +
      "count: 1 asks nothing: it returns one random seed, for a player who wants the DM to choose.",
    inputSchema: z.object({
      count: z.number().int().min(1).max(10).optional().describe("How many premises to offer. Default 5; 1 picks one for the player."),
    }).strict(),
  },
  async ({ count }) => {
    const choices = randomCampaignSeeds(count ?? 5, Math.random, loadRecentPicks().seeds)
    rememberPicks(seedPicks(choices.map(c => c.id)))
    if (choices.length === 1) {
      return json({ asked: false, seedId: choices[0].id, seed: choices[0], next: "Call start_campaign with this seedId and a campaign name." })
    }
    const picked = await askSeedChoice(choices)
    if (picked) {
      return json({ asked: true, seedId: picked.id, teaser: picked.teaser, levelRange: picked.levelRange, next: "Call start_campaign with this seedId and a campaign name." })
    }
    return json({
      asked: false,
      choices: choices.map(({ id, teaser, tone, levelRange }) => ({ id, teaser, tone, levelRange })),
      next: "Read the player these teasers (only the teasers) and ask which one they want, then call start_campaign with its id as seedId. Call lore_seed_choices again if they want different options.",
    })
  },
)

/* -- Campaign Tooling -- */

const questStatusSchema = z.enum(["active", "completed", "failed"])

server.registerTool(
  "start_campaign",
  {
    title: "Start a campaign",
    description:
      "Start a new campaign and make it active. Refuses only if a campaign with this name already exists (case/whitespace-insensitive, like character names) -- other saved campaigns are unaffected (see list_campaigns/switch_campaign for working with more than one). Call lore_seed_choices first to offer the player random premises (or lore_list kind campaign_seed to browse them all), then pass the chosen id as seedId to seed the campaign from it; omit seedId to start blank. A seed is a setting: the villain is rolled from the seed's pool (its usual villain, plus the alternates it lists or, if it lists none, every villain of its tone that fits its level range; a seed written around its villain keeps only that one; recent ones skipped), the PC's hook and the opening scene are each rolled from the seed's few, and one or two complications are rolled into the first log entry and the quest notes. Pass bbegOverride (a name from lore_list kind bbeg, any tone) to choose the villain instead. The seed's arc also rolls mcguffinChance (default 1 in 2) for a MacGuffin, added in the same write (mcguffin.line is the player's line; generate_mcguffin isn't needed); each later arc rolls again once no MacGuffin is open. Pass stakes, lines and veils from session zero so nothing rolled crosses a line. The reply's bbeg field names the villain and complications lists the twists -- keep the villain from the player.",
    inputSchema: z.object({
      name: z.string().describe("Title of this campaign/playthrough"),
      seedId: z
        .string()
        .optional()
        .describe("Id of a campaign seed from lore_list (kind campaign_seed). Omit to start blank."),
      bbegOverride: z
        .string()
        .optional()
        .describe("Name of a BBEG from lore_list (kind bbeg) to use instead of a rolled one. Omit to roll."),
      stakes: z.string().optional().describe("Session zero's answer on darkness and lethality, as set_campaign takes it"),
      lines: z.array(z.string()).optional().describe(`Content that must never appear: content topics (${TOPIC_IDS}) or free text`),
      veils: z.array(z.string()).optional().describe("Content that may happen, but off-screen: content topics or free text"),
      mcguffinChance: z.number().min(0).max(1).optional().describe("Chance (0-1) that each new arc, this seed's included, gets a MacGuffin. Default 0.5"),
      setting: z.string().max(160).optional().describe('Optional campaign setting / region, e.g. "Forgotten Realms — Sword Coast"'),
    }).strict(),
  },
  async ({ name, seedId, bbegOverride, stakes, lines, veils, mcguffinChance, setting }) => {
    assertNoEncounterForCampaignChange()
    const sessionZero = stakes !== undefined || lines !== undefined || veils !== undefined ? { stakes, lines, veils } : undefined
    const { campaign, bbeg, complications, mcguffin, picks } = startCampaign(name, seedId, bbegOverride, Math.random, loadRecentPicks(), sessionZero, mcguffinChance, setting)
    if (seedId) rememberPicks([...seedPicks([seedId]), ...picks])
    // levelRange: the levels the seed is written for; create_character_from_srd's level starts the hero there.
    const constraints = campaignConstraints(campaign)
    return json({ ...campaign.toJSON(), ...(seedId ? { levelRange: findSeedPreview(seedId).levelRange } : {}), ...(bbeg ? { bbeg, complications } : {}), ...(mcguffin ? { mcguffin } : {}), ...(constraints ? { constraints } : {}) })
  },
)

server.registerTool(
  "list_campaigns",
  {
    title: "List every saved campaign",
    description: "List every saved campaign's name and current summary, marking which one is active.",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    const { campaigns, skipped } = listCampaignsStore()
    return json({ campaigns, ...(skipped.length > 0 ? { skipped } : {}) })
  },
)

server.registerTool(
  "switch_campaign",
  {
    title: "Switch the active campaign",
    description:
      "Set a different saved campaign as active. Throws if no campaign with that name has been saved -- see list_campaigns.",
    inputSchema: z.object({
      name: z.string().describe("Name of the saved campaign to make active"),
    }).strict(),
  },
  async ({ name }) => {
    assertNoEncounterForCampaignChange()
    return json(switchCampaign(name))
  },
)

server.registerTool(
  "get_campaign",
  {
    title: "Get the current campaign state",
    description:
      "Call this at the start of every session, before anything else, to pick up where the story left off. The default brief view has " +
      "what a session needs: stakes and lines/veils (null means session zero hasn't happened -- run it), the current summary, the last " +
      "session's recap, active quests (name, escalation stage, progress, partOf, first line of notes), up to 12 NPCs still standing with disposition and " +
      "motive (those tied to an active quest first, then the newest; npcsOmitted counts the rest), location names, unrevealed secrets (clues left out), the party's live status (partyRoster), and the 5 most recent log " +
      "entries. quest: <name> returns that one quest in full (its whole notes). detail \"full\" returns the whole record (every quest, NPC " +
      "and location in full, secrets with their clues, and the log paginated by limit/fullLog).",
    inputSchema: z.object({
      detail: z.enum(["brief", "full"]).default("brief").describe("brief (default) for session start; full for the whole record"),
      limit: z.number().int().positive().default(20).describe("full only: max number of most-recent log entries"),
      fullLog: z.boolean().default(false).describe("full only: return every log entry, ignoring limit"),
      quest: z.string().optional().describe("Return only this quest, in full (name matched loosely); detail is then ignored"),
    }).strict(),
  },
  async ({ detail, limit, fullLog, quest }) =>
    json(quest !== undefined ? loadCampaign().findQuest(quest) : campaignView(loadCampaign(), { detail, limit, fullLog })),
)

server.registerTool(
  "get_party_sheet",
  {
    _meta: PARTY_VIEW_PANE,
    title: "Open live Party Sheet & Harptos clock",
    description:
      "Open or refresh the live, auto-syncing Party Sheet side panel (ui://dnd/party) showing the active campaign's Forgotten Realms Harptos clock, weather, party HP/AC/gold/XP/spells/inventory, and versioned portraits. Never includes unrevealed DM secrets.",
    inputSchema: z.object({}).strict(),
  },
  async () => {
    const payload = buildPartySheetPayload()
    if (!payload.hasCampaign || !payload.campaign) {
      return reply(payload.message ?? "No active campaign.", payload)
    }
    const clockLine = payload.campaign.worldClock?.formatted ?? "Harptos date unset"
    const rosterLine = (payload.party ?? [])
      .map(m => `${m.sheet.name} (${m.sheet.hp}/${m.sheet.maxHP} HP, AC ${m.sheet.effectiveAC})`)
      .join(" | ")
    return reply(`${payload.campaign.name} — ${clockLine}${rosterLine ? ` — ${rosterLine}` : ""}`, payload)
  },
)

server.registerTool(
  "ui_get_party_sheet",
  {
    _meta: PARTY_VIEW_ONLY,
    title: "Fetch live Party Sheet payload (party view)",
    description:
      "App-only polling endpoint for ui://dnd/party. Pass sinceHash for a fast stat-based check that returns { unchanged: true } when nothing on disk changed.",
    inputSchema: z.object({
      sinceHash: z.string().optional().describe("Previous fingerprint hash; returns unchanged: true when identical"),
    }).strict(),
  },
  async ({ sinceHash }) => json(buildPartySheetPayload({ sinceHash })),
)

server.registerTool(
  "ui_get_character_portrait",
  {
    _meta: PARTY_VIEW_ONLY,
    title: "Fetch character portrait image (party view)",
    description:
      "App-only portrait loader for ui://dnd/party. Reads the active version's upper or fullbody portrait (or a specific relativePath from ui_list_character_portraits) from campaigns/<campaign-slug>/portraits/ as a base64 data URI.",
    inputSchema: z.object({
      characterName: z.string().describe("Party member name"),
      variant: z.enum(["upper", "fullbody"]).describe("Portrait framing variant"),
      relativePath: z.string().trim().min(1).optional().describe("Optional relative path inside portraits/ to preview a specific gallery image"),
    }).strict(),
  },
  async ({ characterName, variant, relativePath }) => json(loadCharacterPortrait(characterName, variant, relativePath)),
)

server.registerTool(
  "ui_list_character_portraits",
  {
    _meta: PARTY_VIEW_ONLY,
    title: "List available portrait images for a character (party view)",
    description:
      "App-only portrait gallery lister for ui://dnd/party. Scans campaigns/<campaign-slug>/portraits/<character>/ (v1, v2, reference, custom, etc.) and returns metadata without base64 blobs.",
    inputSchema: z.object({
      characterName: z.string().describe("Party member name"),
    }).strict(),
  },
  async ({ characterName }) => json(listCharacterPortraits(characterName)),
)

server.registerTool(
  "ui_set_character_portrait",
  {
    _meta: PARTY_VIEW_ONLY,
    title: "Switch or upload a character's portrait (party view)",
    description:
      "App-only portrait switcher/uploader for ui://dnd/party. Switches activeUpper/activeFullbody to an existing image (relativePath or version) or saves an uploaded image append-only into <character>/custom/ without overwriting existing v<N> files.",
    inputSchema: z.object({
      characterName: z.string().describe("Party member name"),
      variant: z.enum(["upper", "fullbody"]).describe("Which portrait slot to update"),
      relativePath: z.string().trim().min(1).optional().describe("Relative path inside portraits/ to activate"),
      version: z.number().int().min(1).optional().describe("Switch the character to a full version folder (v<N>)"),
      uploadDataUri: z.string().min(1).optional().describe("Base64 image data URI (JPEG, PNG, or WebP) to save append-only into <character>/custom/ and activate"),
      fileName: z.string().optional().describe("Original filename hint for uploaded image"),
    }).strict(),
  },
  async input => {
    const res = setCharacterPortrait(input)
    return reply(res.line, res)
  },
)

server.registerTool(
  "ui_equip_item",
  {
    _meta: PARTY_VIEW_ONLY,
    title: "Equip or unequip an inventory item (party view)",
    description:
      "App-only inventory action for ui://dnd/party. Equips or unequips a carried item on a party member with automatic AC refresh and live Battle Map sync.",
    inputSchema: z.object({
      characterName: z.string().trim().min(1).describe("Party member name"),
      itemName: z.string().trim().min(1).describe("Exact carried item name"),
      equipped: z.boolean().describe("True to equip, false to unequip"),
      itemIndex: z.number().int().min(0).optional().describe("Optional exact inventory index for duplicate-named items"),
      hand: z.enum(["main", "off", "ranged"]).optional().describe("Optional explicit weapon slot (Main Hand, Off-Hand, or Ranged)"),
    }).strict(),
  },
  async ({ characterName, itemName, equipped, itemIndex, hand }) => {
    const { line, ...result } = equipPartyItem(characterName, itemName, equipped, currentEncounter, { itemIndex, hand })
    return reply(line, result)
  },
)

server.registerTool(
  "ui_transfer_item",
  {
    _meta: PARTY_VIEW_ONLY,
    title: "Transfer an item between party members (party view)",
    description:
      "App-only inventory action for ui://dnd/party. Moves an item from one party member to another, optionally equipping it immediately with automatic AC refresh and live Battle Map sync.",
    inputSchema: z.object({
      fromCharacter: z.string().trim().min(1).describe("Current holder's name"),
      toCharacter: z.string().trim().min(1).describe("Recipient party member's name"),
      itemName: z.string().trim().min(1).describe("Item name to transfer"),
      equip: z.boolean().optional().describe("If true, equip on the recipient immediately"),
      quantity: z.number().int().min(1).optional().describe("Count to transfer for stacked items"),
      itemIndex: z.number().int().min(0).optional().describe("Optional exact inventory index for duplicate-named items"),
      hand: z.enum(["main", "off", "ranged"]).optional().describe("Optional explicit weapon slot when equipping on recipient"),
    }).strict(),
  },
  async ({ fromCharacter, toCharacter, itemName, equip, quantity, itemIndex, hand }) => {
    const { line, ...result } = transferPartyItem(fromCharacter, toCharacter, itemName, { equip, quantity, itemIndex, hand }, currentEncounter)
    return reply(line, result)
  },
)

server.registerTool(
  "ui_apply_loadout",
  {
    _meta: PARTY_VIEW_ONLY,
    title: "Apply selected party gear optimizations (party view)",
    description:
      "App-only batch action for ui://dnd/party. Applies the player's checked gear equip/transfer proposals across the party atomically.",
    inputSchema: z.object({
      actions: z.array(z.object({
        fromCharacter: z.string().trim().min(1),
        toCharacter: z.string().trim().min(1),
        itemName: z.string().trim().min(1),
      }).strict()).min(1).max(20),
    }).strict(),
  },
  async ({ actions }) => {
    const { line, ...result } = applyPartyLoadoutActions(actions, currentEncounter)
    return reply(line, result)
  },
)

server.registerTool(
  "get_world_map",
  {
    _meta: ATLAS_VIEW_PANE,
    title: "Open live Exploration Atlas & World Map",
    description:
      "Open or refresh the interactive Pointcrawl Exploration Atlas side panel (ui://dnd/atlas) showing the active campaign's world/region/local/dungeon maps, discovered pins, routes with travel times, live party pin, Harptos clock, and optional custom map art from campaigns/<slug>/maps/. Hidden pins and undiscovered secret routes are excluded from this view.",
    inputSchema: z.object({
      mapId: z.string().optional().describe("Optional map id or name to view instead of the active map"),
    }).strict(),
  },
  async ({ mapId }) => {
    const payload = buildAtlasPayload({ mapId })
    if (!payload.hasCampaign || !payload.hasAtlas || !payload.activeMap) {
      return reply(payload.message ?? "No exploration map yet.", payload)
    }
    const partyPart = payload.partyLocation ? ` · Party at ${payload.partyLocation.pinName}` : ""
    return reply(
      `${payload.activeMap.name} (${payload.activeMap.scope}, ${payload.activeMap.pins.length} visible pins, ${payload.activeMap.routes.length} routes)${partyPart}`,
      payload,
    )
  },
)

server.registerTool(
  "ui_get_world_map",
  {
    _meta: ATLAS_VIEW_ONLY,
    title: "Fetch live Exploration Atlas payload (atlas view)",
    description:
      "App-only polling endpoint for ui://dnd/atlas. Pass sinceHash for a fast stat-based check returning { unchanged: true } when nothing on disk changed.",
    inputSchema: z.object({
      sinceHash: z.string().optional().describe("Previous fingerprint hash; returns unchanged: true when identical"),
      mapId: z.string().optional().describe("Optional specific map id to view"),
    }).strict(),
  },
  async ({ sinceHash, mapId }) => json(buildAtlasPayload({ sinceHash, mapId, fallbackToActive: true })),
)

server.registerTool(
  "ui_get_map_image",
  {
    _meta: ATLAS_VIEW_ONLY,
    title: "Fetch custom map background image (atlas view)",
    description:
      "App-only loader for ui://dnd/atlas. Reads the map's custom backgroundImage from campaigns/<campaign-slug>/maps/ as a base64 data URI.",
    inputSchema: z.object({
      mapId: z.string().optional().describe("Map id (defaults to active map)"),
    }).strict(),
  },
  async ({ mapId }) => json(loadMapBackgroundImage(mapId)),
)

server.registerTool(
  "upsert_map",
  {
    title: "Create, update, or remove an exploration pointcrawl map",
    description:
      "Create, update, or remove a world/region/local/dungeon pointcrawl map in the active campaign's atlas. " +
      "Renders a crisp built-in cartographic parchment SVG by default (theme: parchment/fen/underdark/frost), or pass `backgroundImage` (a filename inside campaigns/<campaign-slug>/maps/, e.g. \"gallowmere_fen.jpg\") to overlay pointcrawl pins, routes, and the live party marker on top of custom illustrated map art. " +
      "Use parentMapId (and childMapId on pins) to nest local/dungeon maps inside regional maps.",
    inputSchema: z.object({
      name: z.string().min(1).max(120).describe('Map title, e.g. "Gallowmere Fen" or "Sword Coast"'),
      id: z.string().max(80).optional().describe("Optional stable kebab-case map id (derived from name when omitted)"),
      scope: z.enum(MAP_SCOPES).optional().describe("world, region (default), local, or dungeon"),
      theme: z.enum(MAP_THEMES).optional().describe("Procedural parchment style when no custom art is set: parchment, fen, underdark, or frost"),
      scaleLabel: z.string().max(80).optional().describe('Scale bar caption, e.g. "1 inch ≈ 1 mile". Pass "" to clear.'),
      backgroundImage: z.string().max(160).optional().describe('Optional image filename inside campaigns/<campaign-slug>/maps/ (e.g. "gallowmere_fen.jpg"). Pass "" to revert to procedural parchment.'),
      parentMapId: z.string().max(80).optional().describe('Optional parent map id for a "↑ Back to Parent" breadcrumb. Pass "" to clear.'),
      setActive: z.boolean().optional().describe("Make this map the active map shown by default"),
      remove: z.boolean().optional().describe("Delete this map from the atlas"),
    }).strict(),
  },
  async ({ name, id, scope, theme, scaleLabel, backgroundImage, parentMapId, setActive, remove }) => {
    return withCampaign(campaign => {
      if (remove) {
        const res = removeAtlasMap(campaign.atlas, id ?? name)
        campaign.atlas = res.atlas
        return json({ removed: true, map: res.removed })
      }
      const res = upsertAtlasMap(campaign.atlas, { id, name, scope, theme, scaleLabel, backgroundImage, parentMapId, setActive })
      campaign.atlas = res.atlas
      const availableMapImages = listAvailableMapImages(campaign.name)
      return json({
        created: res.created,
        map: res.map,
        activeMapId: campaign.atlas.activeMapId,
        ...(availableMapImages.length ? { availableMapImages } : {}),
      })
    })
  },
)

server.registerTool(
  "upsert_map_pin",
  {
    title: "Place, update, or remove a location pin on a pointcrawl map",
    description:
      "Place, update, or remove a pointcrawl location pin on an exploration map (defaults to the active map). " +
      "Coordinates x and y are normalized 0-100 (% of width and height; top-left is 0,0, bottom-right is 100,100) so pins stay aligned across both procedural parchment and custom map art. " +
      'Use status "visited" / "known" / "rumored" (shown with a dashed ? badge) / "hidden" (DM-only, invisible on the player World Map until revealed or traveled to). ' +
      "Name pins identically to upsert_location entries so descriptions, notes, and NPCs lastSeen cross-reference automatically.",
    inputSchema: z.object({
      name: z.string().min(1).max(120).describe('Location pin name, e.g. "The Drowned Reed"'),
      mapId: z.string().max(80).optional().describe("Map id or name (defaults to the active map)"),
      id: z.string().max(80).optional().describe("Optional stable pin id"),
      x: z.number().min(0).max(100).optional().describe("Horizontal position 0-100 (required when creating a new pin)"),
      y: z.number().min(0).max(100).optional().describe("Vertical position 0-100 (required when creating a new pin)"),
      kind: z.enum(MAP_PIN_KINDS).optional().describe("Icon kind: city, town, village, tavern, keep, temple, ruin, dungeon, cave, camp, landmark, hazard, port, or wilds"),
      status: z.enum(PIN_DISCOVERY_STATES).optional().describe("Discovery state: visited, known, rumored, or hidden (DM-only)"),
      summary: z.string().max(260).optional().describe('Short hover/card summary for this pin. Pass "" to clear.'),
      childMapId: z.string().max(80).optional().describe('Optional sub-map id to zoom into when clicking this pin. Pass "" to clear.'),
      setPartyHere: z.boolean().optional().describe("Place the live party marker on this pin immediately (without advancing time)"),
      remove: z.boolean().optional().describe("Remove this pin (and any routes attached to it)"),
    }).strict(),
  },
  async ({ name, mapId, id, x, y, kind, status, summary, childMapId, setPartyHere, remove }) => {
    return withCampaign(campaign => {
      if (remove) {
        const res = removeAtlasPin(campaign.atlas, id ?? name, mapId)
        return json({ removed: true, mapId: res.map.id, pin: res.removed })
      }
      const res = upsertAtlasPin(campaign.atlas, { mapId, id, name, x, y, kind, status, summary, childMapId, setPartyHere })
      campaign.atlas = res.atlas
      return json({
        created: res.created,
        mapId: res.map.id,
        pin: res.pin,
        ...(campaign.atlas.partyLocation ? { partyLocation: campaign.atlas.partyLocation } : {}),
      })
    })
  },
)

server.registerTool(
  "upsert_map_route",
  {
    title: "Create, update, or remove a route between two map pins",
    description:
      "Connect two pins on an exploration pointcrawl map with a route (road, trail, water, secret, or dangerous), travel time in hours, optional label/notes, and optional curved waypoints (0-100). " +
      "Set discovered: false to keep a secret path hidden on the player World Map until discovered or traversed via travel_to.",
    inputSchema: z.object({
      from: z.string().min(1).describe("Starting pin name or id"),
      to: z.string().min(1).describe("Ending pin name or id"),
      mapId: z.string().max(80).optional().describe("Map id or name (defaults to the active map)"),
      kind: z.enum(ROUTE_KINDS).optional().describe("Route style: road, trail (default), water, secret, or dangerous"),
      travelHours: z.number().min(0).max(2400).optional().describe("Travel duration in hours (e.g. 0.5 for 30 min, 4 for a watch, 24 for 1 day)"),
      label: z.string().max(80).optional().describe('Short route label shown on the map, e.g. "Willow Causeway". Pass "" to clear.'),
      notes: z.string().max(260).optional().describe('Hover/dossier notes (hazards, landmarks, toll, directions). Pass "" to clear.'),
      bidirectional: z.boolean().optional().describe("Whether the route can be traveled both ways (default true)"),
      discovered: z.boolean().optional().describe("Whether the route is visible on the player World Map (default true; false = hidden secret path)"),
      waypoints: z.array(z.object({ x: z.number().min(0).max(100), y: z.number().min(0).max(100) }).strict()).max(12).optional().describe("Optional intermediate curve points (0-100); pass [] to reset to automatic curve"),
      remove: z.boolean().optional().describe("Remove the route connecting `from` and `to`"),
    }).strict(),
  },
  async ({ from, to, mapId, kind, travelHours, label, notes, bidirectional, discovered, waypoints, remove }) => {
    return withCampaign(campaign => {
      if (remove) {
        const res = removeAtlasRoute(campaign.atlas, from, to, mapId)
        return json({ removed: true, mapId: res.map.id, route: res.removed })
      }
      const res = upsertAtlasRoute(campaign.atlas, { mapId, from, to, kind, travelHours, label, notes, bidirectional, discovered, waypoints })
      return json({ created: res.created, mapId: res.map.id, route: res.route })
    })
  },
)

server.registerTool(
  "travel_to",
  {
    title: "Move the party to a destination pin and advance travel time",
    description:
      "Move the party marker to a destination pin on the exploration atlas. " +
      "Upgrades the destination to \"visited\", marks any connecting route discovered, switches the active map if needed, " +
      "automatically advances the campaign's Harptos worldClock by the connecting route's travelHours (or an explicit `hours` override), " +
      "logs the journey, and reports recommended encounter_check watches (roughly 1 per 4 hours of wilderness travel).",
    inputSchema: z.object({
      destination: z.string().min(1).describe("Destination pin name or id"),
      mapId: z.string().max(80).optional().describe("Optional map id or name (searches active map first, then other maps when omitted)"),
      hours: z.number().min(0).max(2400).optional().describe("Override travel duration in hours (defaults to the connecting route's travelHours, or 0 if unlinked)"),
      weather: z.string().max(160).optional().describe('Optional updated weather upon arrival; pass "" to clear'),
      log: z.boolean().optional().describe("Append a journey line to the campaign log (default true)"),
      note: z.string().max(240).optional().describe("Optional extra note appended to the travel log line"),
    }).strict(),
  },
  async ({ destination, mapId, hours, weather, log, note }) => {
    return withCampaign(campaign => {
      const result = travelPartyTo(campaign, { destination, mapId, hours, weather, log, note })
      const elapsedMinutes = Math.round((result.travelHours ?? 0) * 60)
      const expiredEffects = elapsedMinutes > 0
        ? expireTemporaryEffects({ maxDurationMinutes: elapsedMinutes, partyMembers: campaign.partyMembers, encounter: currentEncounter })
        : []
      const timeSuffix = result.time ? ` · Now ${result.time.formatted}` : ""
      const watchSuffix =
        result.recommendedEncounterChecks > 0
          ? ` (${result.recommendedEncounterChecks} travel watch${result.recommendedEncounterChecks > 1 ? "es" : ""} — consider encounter_check)`
          : ""
      return reply(
        `Party traveled ${result.from ? `from ${result.from.name} ` : ""}to ${result.to.name} (${result.travelLabel})${timeSuffix}${watchSuffix}`,
        { ...result, ...(expiredEffects.length ? { expiredEffects } : {}) },
      )
    })
  },
)

server.registerTool(
  "close_session",
  {
    title: "Close the session or save a checkpoint",
    description:
      "End a play session or save a clean checkpoint for continuing in a new conversation: stores lastSessionRecap (for a \"previously on\" opener), " +
      "optionally replaces currentSummary, saves structured continuity memory (sceneAnchor, merged voiceNotes, merged relationships, openPromises — all returned by get_campaign's brief), " +
      "optionally nudges chaos (+1 if out of control, -1 if held), resets per-session threat pacing, and logs the recap. " +
      "When the player says \"checkpoint\" or stops for the day, first sync any changed NPCs/quests/locations/secrets/personas, then call close_session with these fields filled from the session.",
    inputSchema: z.object({
      recap: z.string().describe("What happened this session, in a few sentences -- decisions made, threads opened, where things stand"),
      summary: z.string().optional().describe("A new current summary: pass it whenever the situation changed, so the next session's brief isn't stale"),
      sceneAnchor: z.string().max(400).optional().describe('Immediate micro-scene details for seamless resumption: exact spot, time of day, hidden gear, active constraints (e.g. "Skiff hidden under east reeds; 2h to dusk"). Pass "" to clear.'),
      voiceNotes: z.record(z.string(), z.string().max(240)).optional().describe('Speech quirks and voice notes keyed by character/NPC name, e.g. {"Old Tam": "drops g\'s, taps pipe before answering"}. Merged with existing notes; pass "" as value to remove an entry.'),
      relationships: z.record(z.string(), z.string().max(240)).optional().describe('Party and NPC relationship dynamics keyed by pair or label, e.g. {"Kai <-> Milo": "grudging trust after the bridge"}. Merged with existing entries; pass "" as value to remove.'),
      openPromises: z.array(z.string().max(200)).max(15).optional().describe('Informal promises, debts, standing orders, and running threads not tracked as formal quests (replaces the active list; pass [] to clear).'),
      chaosDelta: z.union([z.literal(-1), z.literal(1)]).optional().describe("Optional oracle chaos nudge (kept within 1-9): +1 if the session ended out of control, -1 if the party held it."),
    }).strict(),
  },
  async ({ recap, summary, sceneAnchor, voiceNotes, relationships, openPromises, chaosDelta }) => {
    return withCampaign(campaign => {
      const xpAwardsThisSession = campaign.xpAwardsThisSession()
      const hasOptions =
        sceneAnchor !== undefined ||
        voiceNotes !== undefined ||
        relationships !== undefined ||
        openPromises !== undefined ||
        chaosDelta !== undefined
      const entry = campaign.closeSession(
        recap,
        summary,
        hasOptions ? { sceneAnchor, voiceNotes, relationships, openPromises, chaosDelta } : undefined,
      )
      return json({
        lastSessionRecap: campaign.lastSessionRecap,
        summaryReplaced: summary !== undefined,
        ...(campaign.continuity ? { continuity: campaign.continuity } : {}),
        ...(chaosDelta !== undefined ? { chaos: campaign.chaos } : {}),
        xpAwardsThisSession,
        ...(xpAwardsThisSession === 0 ? { note: "No XP was awarded this session. If the party got past a real obstacle without a fight, award_xp it now." } : {}),
        logged: entry,
      })
    })
  },
)

server.registerTool(
  "set_time",
  {
    title: "Set the campaign's Forgotten Realms date, time, and weather",
    description:
      "Initialize or set the active campaign's in-game clock using the Forgotten Realms Calendar of Harptos (Dalereckoning, DR). " +
      `Months (30 days / 3 tendays each): ${HARPTOS_MONTHS.map(m => `${m.number} ${m.name} (${m.alias})`).join(", ")}. ` +
      `Annual festivals: ${HARPTOS_FESTIVALS.map(f => f.leapOnly ? `${f.name} (leap years: year % 4 === 0)` : f.name).join(", ")}. ` +
      "Omitted fields keep their current values when the clock is already set (or default to 1 Hammer, 1492 DR, 08:00 when initializing). " +
      "Once set, get_campaign shows worldClock and party_short_rest (+1h) / party_long_rest (+8h) advance it automatically.",
    inputSchema: z.object({
      year: z.number().int().optional().describe("Dalereckoning year (e.g. 1492). Defaults to existing year or 1492 DR."),
      month: z.union([z.string(), z.number().int().min(1).max(12)]).optional().describe('Harptos month name ("Marpenoth"), alias ("Leaffall"), or number 1-12. Mutually exclusive with festival.'),
      day: z.number().int().min(1).max(30).optional().describe("Day of the month (1-30). Defaults to 1 when changing month without day."),
      festival: z.string().optional().describe('Intercalary festival day: "Midwinter", "Greengrass", "Midsummer", "Shieldmeet" (leap years only), "Highharvestide", or "The Feast of the Moon". Mutually exclusive with month/day.'),
      hour: z.number().int().min(0).max(23).optional().describe("Hour of day (0-23). Defaults to existing hour or 8 on first set."),
      minute: z.number().int().min(0).max(59).optional().describe("Minute of hour (0-59). Resets to 0 if hour is passed without minute."),
      weather: z.string().max(160).optional().describe('Current weather / atmosphere (e.g. "Cold fen fog and drizzle"). Pass "" to clear.'),
    }).strict(),
  },
  async ({ year, month, day, festival, hour, minute, weather }) => {
    return withCampaign(campaign => {
      const clock = campaign.setWorldClock({ year, month, day, festival, hour, minute, weather })
      const view = worldClockView(clock)
      return reply(view.formatted + (view.weather ? ` — ${view.weather}` : ""), view)
    })
  },
)

server.registerTool(
  "advance_time",
  {
    title: "Advance the campaign's Forgotten Realms clock",
    description:
      "Move the active campaign's Calendar of Harptos clock strictly forward during travel, rituals, exploration, waiting, or downtime. " +
      "Pass numeric durations (minutes, hours, days, tendays — where 1 tenday = 10 days) OR `until` to jump forward to the next named time of day " +
      "(dawn 06:00, morning 08:00, highsun 12:00, afternoon 14:00, dusk 18:00, evening 20:00, night 22:00, midnight 00:00). " +
      "Automatically rolls across 30-day months, annual festival days, Shieldmeet leap years, seasons, and years, reporting any crossed festivals or season/year changes. " +
      "Requires set_time to have initialized the campaign clock first.",
    inputSchema: z.object({
      minutes: z.number().int().min(0).optional().describe("Minutes to advance (e.g. 10 for a ritual cast)"),
      hours: z.number().int().min(0).optional().describe("Hours to advance (e.g. 4 for a travel watch)"),
      days: z.number().int().min(0).optional().describe("Days to advance"),
      tendays: z.number().int().min(0).optional().describe("Tendays to advance (1 tenday = 10 days)"),
      until: z.enum(ADVANCE_UNTIL_TARGETS).optional().describe("Jump forward to the next occurrence of this time of day (mutually exclusive with numeric durations)"),
      weather: z.string().max(160).optional().describe('Optional updated weather after time passes; pass "" to clear'),
      log: z.string().max(300).optional().describe("Optional short note to append to the campaign log stamped with the new Harptos date/time"),
    }).strict(),
  },
  async ({ minutes, hours, days, tendays, until, weather, log }) => {
    return withCampaign(campaign => {
      const result = campaign.advanceWorldClock({ minutes, hours, days, tendays, until, weather })
      const expiredEffects = result.elapsedMinutes > 0
        ? expireTemporaryEffects({ maxDurationMinutes: result.elapsedMinutes, partyMembers: campaign.partyMembers, encounter: currentEncounter })
        : []
      const logged = log?.trim()
        ? campaign.addLogEntry(`[${result.view.formatted}] ${log.trim()}`)
        : undefined
      const summaryLine =
        result.view.formatted +
        (result.view.weather ? ` — ${result.view.weather}` : "") +
        (result.crossedFestivals.length ? ` (crossed: ${result.crossedFestivals.join(", ")})` : "")
      return reply(summaryLine, {
        time: result.view,
        elapsedMinutes: result.elapsedMinutes,
        daysPassed: result.daysPassed,
        crossedFestivals: result.crossedFestivals,
        ...(expiredEffects.length ? { expiredEffects } : {}),
        ...(result.seasonChanged ? { seasonChanged: result.seasonChanged } : {}),
        ...(result.yearChanged ? { yearChanged: result.yearChanged } : {}),
        ...(logged ? { logged } : {}),
      })
    })
  },
)

server.registerTool(
  "add_secret",
  {
    title: "Record a campaign secret",
    description:
      "Record a truth the party hasn't discovered yet (who the traitor is, what's really in the vault) so it stays consistent across " +
      "sessions. Unrevealed secrets show in get_campaign's brief view. They're for the DM: never read them out to the player.",
    inputSchema: z.object({ text: z.string().describe("The secret, stated plainly") }).strict(),
  },
  async ({ text }) => {
    return json(withCampaign(campaign => campaign.addSecret(text)))
  },
)

server.registerTool(
  "reveal_secret",
  {
    title: "Mark a secret as revealed",
    description: "Mark a recorded secret as discovered by the party (matched by its text; partial text is fine).",
    inputSchema: z.object({ text: z.string().describe("The secret's text, or enough of it to identify it") }).strict(),
  },
  async ({ text }) => {
    return json(withCampaign(campaign => campaign.revealSecret(text)))
  },
)

server.registerTool(
  "add_log_entry",
  {
    title: "Add a campaign log entry",
    description: "Append a timestamped entry to the campaign's history.",
    inputSchema: z.object({
      text: z.string().describe("What happened"),
    }).strict(),
  },
  async ({ text }) => {
    return json(withCampaign(campaign => campaign.addLogEntry(text)))
  },
)

server.registerTool(
  "trim_log",
  {
    title: "Trim the campaign's log",
    description:
      "Discards all but the most recent keepLastN log entries. This is never automatic -- call close_session with summary first to capture what matters about the entries you're about to discard, since trim_log's removal is permanent. Rarely needed: the brief already shows only the most recent entries, so trim only a log grown too large to save or read.",
    inputSchema: z.object({
      keepLastN: z.number().int().min(0).describe("Number of most-recent log entries to keep"),
    }).strict(),
  },
  async ({ keepLastN }) => {
    return json(withCampaign(campaign => campaign.trimLog(keepLastN)))
  },
)

server.registerTool(
  "upsert_quest",
  {
    title: "Add, update or remove a quest",
    description:
      "Write a quest in the campaign's live record. A name not yet tracked creates the quest (notes required; status defaults to active; escalationStages optional, for a quest that escalates if left unchecked). " +
      "An existing name updates only the fields given. `escalationStage` (1-indexed into the quest's own `escalationStages`, e.g. auto-populated from a BBEG's escalation list by start_campaign) advances how far the campaign has actually progressed through that arc -- throws if the quest has no escalation stages or the value is out of range. " +
      "A quest with a progress track (a MacGuffin's) can't be completed or failed until its milestones are all marked: pass milestone: true when the party makes real headway (finds a piece, learns a truth, beats a seeker to it). " +
      "The server pays the party XP for what it records: status completed (once, by the quest's kind) and each escalationStage the party pushes a threat back below its lowest yet -- never also award_xp for these. When the party fails or ignores a hook, move the threat on with escalationStage yourself. " +
      "remove: true deletes the quest (name only).",
    inputSchema: z.object({
      name: z.string().describe("Name of the quest"),
      status: questStatusSchema.optional(),
      notes: z.string().optional().describe("Notes about the quest. Required to create one."),
      escalationStages: z
        .array(z.string())
        .optional()
        .describe(
          "Creation only: ordered stages describing how this quest escalates if left unchecked. Most quests have no escalation arc.",
        ),
      escalationStage: z
        .number()
        .int()
        .optional()
        .describe("1-indexed position in the quest's escalationStages the campaign has reached"),
      milestone: z.literal(true).optional().describe("Mark one milestone on an existing quest's progress track"),
      remove: z.literal(true).optional().describe("Remove the quest instead"),
    }).strict(),
  },
  async ({ name, remove, ...fields }) => {
    if (remove) {
      assertRemoveOnly(fields)
      withCampaign(campaign => campaign.removeQuest(name))
      return json({ name, removed: true })
    }
    const { line, data } = withCampaign(campaign => {
      // Keyed by the quest object, which updateQuest changes in place, so its state before this call is known whatever the name's spelling.
      const before = new Map(campaign.quests.map(q => [q, { status: q.status, escalationStage: q.escalationStage }]))
      const { created, quest } = campaign.upsertQuest(name, fields)
      const was = before.get(quest)
      const xp = was ? payQuestXP(campaign, quest, was) : { paid: [] }
      const line = xp.paid.flatMap(p => p.awards.map(a => `${a.name} +${a.xpGained} XP (${p.reason})${a.readyToLevel ? ", ready to level up" : ""}`)).join("; ")
      return { line, data: { created, ...quest, ...(xp.paid.length || xp.skipped ? { xp } : {}) } }
    })
    return line ? reply(line, data) : json(data)
  },
)

const shopStockSchema = z.array(
  z.object({
    itemName: z.string().describe("Name of the item for sale"),
    price: z.number().finite().positive().describe("Price in gp: above 0, and from half to triple the catalog value when the catalog knows the item"),
  }),
)

server.registerTool(
  "upsert_npc",
  {
    title: "Add, update or remove an NPC",
    description:
      "Write an NPC in the campaign's live record. A name not yet tracked creates the NPC (description and disposition required; give them a motive). " +
      "If the party hasn't learned this NPC's name yet, pass nameKnown: false and an observable alias (e.g. 'young woman with a birch broom') so briefs remind you not to leak their name and the World Map masks it; set nameKnown: true once introduced. " +
      "An existing name updates only the fields given. shop makes the NPC a vendor for buy_item, or replaces their stock. remove: true deletes the NPC (name only).",
    inputSchema: z.object({
      name: z.string().describe("Name of the NPC"),
      description: z.string().optional().describe("Who they are. Required to create one."),
      disposition: z.string().optional().describe("How they feel about the party. Required to create one."),
      motive: z.string().optional().describe("What they want -- gives them a reason to push back instead of agreeing to everything"),
      lastSeen: z.string().optional().describe("Where/when they were last seen"),
      nameKnown: z
        .boolean()
        .optional()
        .describe("Set false when the party hasn't learned this NPC's proper name yet (masks their name on the player World Map and flags it in get_campaign); flip to true once introduced"),
      alias: z
        .string()
        .optional()
        .describe("Observable handle used before nameKnown is true (e.g. 'Young woman with a birch broom')"),
      statBlock: z
        .string()
        .optional()
        .describe("An SRD monster index for their mechanics, if relevant"),
      shop: shopStockSchema
        .optional()
        .describe(
          "This NPC's shop stock (replacing any they had), making them a vendor. Stock is infinite/always-available -- buy_item never decrements it.",
        ),
      remove: z.literal(true).optional().describe("Remove the NPC instead"),
    }).strict(),
  },
  async ({ name, remove, ...fields }) => {
    if (remove) {
      assertRemoveOnly(fields)
      withCampaign(campaign => campaign.removeNPC(name))
      return json({ name, removed: true })
    }
    if (fields.shop) validateShopStock(fields.shop)
    return json(withCampaign(campaign => {
      const { created, npc } = campaign.upsertNPC(name, fields)
      return { created, ...npc }
    }))
  },
)

server.registerTool(
  "party_member",
  {
    title: "Add a character to the party, or remove one",
    description:
      "Add a saved character (by name) to the campaign's traveling party, or with remove: true take them out of it. Adding needs the character to exist (create_character_from_srd, generate_companion) and not be in the party already.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      remove: z.literal(true).optional().describe("Remove them from the party instead"),
    }).strict(),
  },
  async ({ name, remove }) => {
    if (!remove && !exists(name)) throw new Error(`Character "${name}" does not exist. Create it first.`)
    return withCampaign(campaign => {
      if (remove) campaign.removePartyMember(name)
      else campaign.addPartyMember(name)
      return json({ partyMembers: campaign.partyMembers })
    })
  },
)

server.registerTool(
  "buy_item",
  {
    title: "Buy an item from a vendor NPC",
    description:
      "Load the campaign's vendor NPC (an NPC with shop stock, set via upsert_npc's shop) and a saved character, charge the character gold for a listed item at its listed price, add the item to their inventory (unequipped, no bonuses), and save. Vendor stock is infinite -- buying never depletes it. Throws if the NPC isn't found, has no shop stock, doesn't sell that item, or the character can't afford it.",
    inputSchema: z.object({
      characterName: z.string().describe("Name of the buying character"),
      npcName: z.string().describe("Name of the vendor NPC"),
      itemName: z.string().describe("Name of the item to buy, as listed in the NPC's shop stock"),
    }).strict(),
  },
  async ({ characterName, npcName, itemName }) => json(buyItem(characterName, npcName, itemName, saveAndSync)),
)

server.registerTool(
  "sell_item",
  {
    title: "Sell an item for gold",
    description:
      "Load a saved character, remove a named item from their inventory, and grant them gold in exchange: half the item's market value (5e convention), from its SRD equipment cost or, for a magic item (homebrew too), its rarity. A `price` may be lower (a bad deal), never higher. An item with no catalog value needs `price`, capped at 500 gp. Throws if the character doesn't have that item.",
    inputSchema: z.object({
      name: z.string().describe("Name of the character"),
      itemName: z.string().describe("Name of the item to sell"),
      price: z
        .number()
        .finite()
        .min(0)
        .optional()
        .describe(
          "Gold gained, at most half the item's catalog value. Omit to get exactly that; required (at most 500) for an item with no catalog value.",
        ),
    }).strict(),
  },
  async ({ name, itemName, price }) => json(sellItem(name, itemName, price, saveAndSync)),
)

server.registerTool(
  "upsert_location",
  {
    title: "Add, update or remove a location",
    description:
      "Write a location in the campaign's live record. A name not yet tracked creates it (description required); an existing name updates only the fields given. " +
      "wanderers sets what encounter_check and roll_encounter draw from there (given location) instead of the campaign's. remove: true deletes it (name only).",
    inputSchema: z.object({
      name: z.string().describe("Name of the location"),
      description: z.string().optional().describe("What it's like. Required to create one."),
      notes: z.string().optional().describe("Anything worth remembering about it"),
      wanderers: z.array(z.string()).optional().describe('What wanders here: SRD monster types (e.g. "undead", "beast"), or "monster:<exact SRD name>" for one story creature'),
      remove: z.literal(true).optional().describe("Remove the location instead"),
    }).strict(),
  },
  async ({ name, remove, ...fields }) => {
    if (remove) {
      assertRemoveOnly(fields)
      withCampaign(campaign => campaign.removeLocation(name))
      return json({ name, removed: true })
    }
    if (fields.wanderers) assertWanderers(fields.wanderers)
    return json(withCampaign(campaign => {
      const { created, location } = campaign.upsertLocation(name, fields)
      return { created, ...location }
    }))
  },
)

server.registerTool(
  "delete_campaign",
  {
    title: "Delete a campaign",
    description:
      "Delete a saved campaign by name. If the deleted campaign was active, the active pointer is cleared -- start_campaign or switch_campaign is needed before other campaign tools work again.",
    inputSchema: z.object({
      name: z.string().describe("Name of the campaign to delete (see list_campaigns). Required: deleting is irreversible, so there is no default."),
    }).strict(),
  },
  async ({ name }) => {
    // Only the active campaign's fight is the live one; another campaign's file goes with it.
    if (isActiveCampaign(name)) assertNoEncounterForCampaignChange()
    deleteCampaignNamed(name)
    return {
      content: [{ type: "text", text: `Campaign "${name}" deleted.` }],
    }
  }
)

/* -- Prompts (slash commands in clients that list them) -- */

const readRepoFile = (relative: string) => fs.readFileSync(path.join(repoRoot, relative), "utf8")
const userMessage = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] })

server.registerPrompt(
  "dm",
  {
    title: "Start a session with the Dungeon Master",
    description: "Load the DM persona (Ael) and style guide, then pick the campaign up where it left off.",
  },
  () =>
    userMessage(
      `${readRepoFile("dm-persona.md")}\n\n---\n\n${readRepoFile("skills/dm/adversary.md")}\n\n---\n\n` +
        "Take on this persona now. When it says to dispatch a subagent and you can't, do that work yourself as a private step. " +
        "Start by calling get_campaign.",
    ),
)

server.registerPrompt(
  "recap",
  {
    title: "Previously on...",
    description: "A short recap of the campaign so far, to start a session.",
  },
  () =>
    userMessage(
      "Call get_campaign, then give me a short \"previously on\" recap in the DM's voice: where we are, what's at stake, and the open threads " +
        "(use lastSessionRecap, the summary, continuity.sceneAnchor/voiceNotes/relationships/openPromises, active quests and recent log). Keep NPC voices and party dynamics true to continuity. A few sentences, no secrets. End on the immediate scene anchor and stop — no 'What do you do?' or choice menu.",
    ),
)

server.registerPrompt(
  "checkpoint",
  {
    title: "Save a campaign checkpoint",
    description: "Sync all world/party changes and save a rich session checkpoint (recap, summary, scene anchor, voice notes, relationships, open promises) so a fresh conversation resumes seamlessly.",
  },
  () =>
    userMessage(
      "Save a clean checkpoint so I can continue this campaign in a fresh conversation:\n" +
        "1. If active companion subagents are running, message each one in parallel asking for (a) a brief 3–5 bullet first-person private journal (what they personally witnessed, who they trust or suspect, what they think is going on, right or wrong, and what worries them next) and (b) their current private directional bonds toward each party member and notable NPC (stance such as hate/resentful/wary/indifferent/respectful/warm/fond/loyal/infatuated/in love plus a short private note), and save both privately with character_set_persona (journal, bonds). Never reveal private bonds or journals to the player.\n" +
        "2. Sync any changed NPCs (upsert_npc, keeping nameKnown: false for unintroduced strangers), quests (upsert_quest), locations (upsert_location), secrets (add_secret/reveal_secret), companion personas (character_set_persona), Harptos time/weather (set_time/advance_time), and World Map party position or new pins (upsert_map_pin/travel_to).\n" +
        "3. Call close_session with: a crisp recap, an updated summary, sceneAnchor (exact current spot, time of day, hidden gear, active constraints), voiceNotes (new or refined speech quirks for NPCs/companions), relationships (evolving party & NPC dynamics), openPromises (active informal promises/standing orders), and chaosDelta if the session shifted control.\n" +
        "4. Confirm in a few lines what was saved (no DM secrets) so I know it's safe to start a fresh chat.",
    ),
)

server.registerPrompt(
  "new_character",
  {
    title: "Create a character",
    description: "Walk through making a new 2024 SRD character, one choice at a time.",
    argsSchema: { concept: z.string().optional().describe("A one-line idea, e.g. \"a disgraced elf knight\"") },
  },
  ({ concept }) =>
    userMessage(
      `Help me create a new character${concept ? ` based on this idea: ${concept}` : ""}. Go one step at a time and wait for my answer at each: ` +
        "species, class, background (use srd_list/srd_lookup to show real options), ability scores (standard array, point buy, or rolled " +
        "with ability_score_generator), skills, and equipment choices. Then create them with create_character_from_srd, add them to the " +
        "party with party_member, and show me the finished sheet.",
    ),
)

const transport = new StdioServerTransport()
await server.connect(transport)
