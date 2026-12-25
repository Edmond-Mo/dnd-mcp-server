/**
 * One entry point for every read-only reference lookup, behind srd_lookup/srd_list and
 * lore_list/lore_find: routes a (category, ruleset) or lore kind to the existing srd.ts,
 * srd2024.ts, lore.ts and campaignSeed.ts functions, so index.ts registers a few tools instead of
 * one per category. No MCP/transport imports.
 */

import {
  findCondition,
  findEquipment,
  findMagicItem,
  findMonster,
  listConditions,
  listEquipment,
  listMagicItems,
  listMonsters,
  monsterStatBlock,
} from "./srd.js"
import {
  findArmor2024,
  listArmorNames2024,
  findBackground2024,
  findClass2024,
  findEquipment2024,
  findFeat2024,
  findHazard2024,
  findMagicItem2024,
  findSpecies2024,
  findSpell2024,
  findSubclass2024,
  findTrap2024,
  findWeapon2024,
  listBackgrounds2024,
  listClasses2024,
  listEquipment2024,
  listFeats2024,
  listHazards2024,
  listMagicItems2024,
  listSpecies2024,
  listSpells2024,
  listSubclasses2024,
  listTraps2024,
  listWeapons2024,
} from "./srd2024.js"
import { findBBEG, findGlossary, findLocation, findNPC, findQuestHook, listBBEGs, listGlossary, listLocations, listNPCs, listQuestHooks } from "./lore.js"
import { findSeedPreview, listCampaignSeeds } from "./campaignSeed.js"

export type Ruleset = "2014" | "2024"

interface CategorySource {
  find: (name: string) => unknown
  list: () => unknown[]
}

/** Which rulesets cache each category. 2024 is the default wherever it exists (see source()). */
const SRD: Record<string, Partial<Record<Ruleset, CategorySource>>> = {
  monster: { "2014": { find: findMonster, list: listMonsters } },
  condition: { "2014": { find: findCondition, list: listConditions } },
  equipment: {
    "2024": { find: findEquipment2024, list: listEquipment2024 },
    "2014": { find: findEquipment, list: listEquipment },
  },
  magic_item: {
    "2024": { find: findMagicItem2024, list: listMagicItems2024 },
    "2014": { find: findMagicItem, list: listMagicItems },
  },
  class: { "2024": { find: findClass2024, list: listClasses2024 } },
  subclass: { "2024": { find: findSubclass2024, list: listSubclasses2024 } },
  species: { "2024": { find: findSpecies2024, list: listSpecies2024 } },
  background: { "2024": { find: findBackground2024, list: listBackgrounds2024 } },
  feat: { "2024": { find: findFeat2024, list: listFeats2024 } },
  weapon: { "2024": { find: findWeapon2024, list: listWeapons2024 } },
  armor: { "2024": { find: findArmor2024, list: listArmorNames2024 } },
  spell: { "2024": { find: findSpell2024, list: listSpells2024 } },
  trap: { "2024": { find: findTrap2024, list: listTraps2024 } },
  hazard: { "2024": { find: findHazard2024, list: listHazards2024 } },
}

export const SRD_CATEGORIES = Object.keys(SRD) as [string, ...string[]]

function source(category: string, ruleset?: Ruleset): { source: CategorySource; ruleset: Ruleset } {
  const byRuleset = SRD[category]
  if (!byRuleset) throw new Error(`Unknown SRD category "${category}". Categories: ${SRD_CATEGORIES.join(", ")}.`)
  const available = Object.keys(byRuleset) as Ruleset[]
  // Number-like keys iterate in ascending order, so the default is chosen explicitly, not by key order.
  const chosen = ruleset ?? (byRuleset["2024"] ? "2024" : "2014")
  const found = byRuleset[chosen]
  if (!found) throw new Error(`No ${chosen} SRD data for "${category}" -- available: ${available.join(", ")}.`)
  return { source: found, ruleset: chosen }
}

/** A monster comes back as a trimmed stat block unless detail is "full"; everything else is the raw cached entry. */
export function srdLookup(category: string, name: string, ruleset?: Ruleset, detail: "brief" | "full" = "brief"): unknown {
  const { source: s } = source(category, ruleset)
  const entry = s.find(name)
  return category === "monster" && detail === "brief" ? monsterStatBlock(entry) : entry
}

/** One page of a category (2024 magic items alone are 874 entries); pass offset + limit for the next page. */
export function srdList(category: string, ruleset?: Ruleset, limit = 100, offset = 0): { ruleset: Ruleset; total: number; offset: number; entries: unknown[] } {
  const { source: s, ruleset: chosen } = source(category, ruleset)
  const all = s.list()
  return { ruleset: chosen, total: all.length, offset, entries: all.slice(offset, offset + limit) }
}

/** Lore kinds; campaign_seed is the premise gallery start_campaign seeds from; glossary holds local setting/canon reference entries. */
export const LORE_KINDS = ["npc", "location", "quest_hook", "bbeg", "campaign_seed", "glossary"] as const
export type LoreKind = (typeof LORE_KINDS)[number]

const LORE: Record<LoreKind, { list: () => Array<{ name?: string; id?: string; description?: string; teaser?: string }>; find: (name: string) => unknown }> = {
  npc: { list: listNPCs, find: findNPC },
  location: { list: listLocations, find: findLocation },
  quest_hook: { list: listQuestHooks, find: findQuestHook },
  bbeg: { list: listBBEGs, find: findBBEG },
  campaign_seed: { list: listCampaignSeeds, find: findSeedPreview },
  glossary: { list: listGlossary, find: findGlossary },
}

const firstSentence = (text: string) => (text.match(/^.*?[.!?](\s|$)/)?.[0] ?? text).trim()

/** A page of one lore kind: names plus a one-sentence summary each (lore_find has the full entry). */
export function loreList(kind: LoreKind, limit = 20, offset = 0): { total: number; offset: number; entries: { name: string; summary: string }[] } {
  const all = LORE[kind].list()
  return {
    total: all.length,
    offset,
    entries: all.slice(offset, offset + limit).map(e => ({
      name: e.name ?? e.id ?? "",
      summary: firstSentence(e.description ?? e.teaser ?? ""),
    })),
  }
}

export function loreFind(kind: LoreKind, name: string): unknown {
  return LORE[kind].find(name)
}
