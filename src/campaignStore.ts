/**
 * File-backed persistence for campaigns, keyed by slugified name (mirrors characterStore.ts's
 * one-file-per-name pattern) under data/campaigns/. Exactly one campaign is "active" at a time, so
 * every existing zero-arg exists()/load() call site keeps working unchanged. Each process remembers
 * its own active campaign in memory, so two sessions sharing data/ never swap campaigns; the pointer
 * file (data/active-campaign.json) only tells a newly started process where the last session left
 * off. save(campaign) sets the
 * saved campaign active (unless passed activate: false, as set_campaign does after its form), since every existing call site round-trips a campaign it just loaded
 * (same name in, same name out); only start_campaign (new campaign) and switch_campaign (explicit
 * switch) have a visible effect on which campaign that is.
 *
 * A legacy single data/campaign.json (this store's only file before multi-campaign support) is
 * migrated automatically, exactly once, into this layout -- see migrateLegacyCampaignIfPresent().
 * The migration check runs from every read entry point (getActiveName/existsNamed/list), not just
 * exists()/load(), so no caller can observe a false "nothing exists" state while an unmigrated
 * legacy file is still sitting on disk (a caller that saw "no campaigns" and started a fresh one
 * under the same name would otherwise strand the real data permanently, since the active pointer
 * would already be set by the time migration was ever checked).
 */

import fs from "fs"
import path from "path"
import { isDeepStrictEqual } from "util"
import { slugifyName } from "./slug.js"
import { atomicWriteFileSync, readAllJson, readJson } from "./atomicWrite.js"
import { Campaign, RULING_PREFIX, type CampaignOptions } from "./campaign.js"
import { findSeed, rollCampaignSeed, type SeedComplication } from "./campaignSeed.js"
import { rollArcMcGuffin } from "./mcguffin.js"
import type { Rng } from "./dice.js"
import { section, type Pick, type RecentPicks } from "./recentPicks.js"

import { dataDir } from "./paths.js"

const campaignsDir = path.join(dataDir, "campaigns")
const activePointerFile = path.join(dataDir, "active-campaign.json")
const legacyCampaignFile = path.join(dataDir, "campaign.json")

interface ActivePointer {
  name: string
}

export function slugify(name: string): string {
  return slugifyName(name, "Campaign")
}

function campaignFilePath(name: string): string {
  return path.join(campaignsDir, `${slugify(name)}.json`)
}

/** A campaign's saved fight (see encounterService's encounterSnapshotFile). Lives here so deleting a campaign deletes its fight too. */
export function campaignEncounterFile(name: string, root = dataDir): string {
  return path.join(root, "encounters", `${slugify(name)}.json`)
}

function readActivePointer(): ActivePointer | null {
  if (!fs.existsSync(activePointerFile)) {
    return null
  }
  return readJson<ActivePointer>(activePointerFile)
}

function existsNamedRaw(name: string): boolean {
  return fs.existsSync(campaignFilePath(name))
}

// Held per process: two sessions sharing data/ must not swap each other's campaign. The pointer
// file only tells a newly started process where the last session left off.
let activeName: string | null | undefined

function getActiveNameRaw(): string | null {
  if (activeName === undefined) activeName = readActivePointer()?.name ?? null
  return activeName
}

export function setActive(name: string): void {
  fs.mkdirSync(dataDir, { recursive: true })
  atomicWriteFileSync(activePointerFile, JSON.stringify({ name }, null, 2))
  activeName = name
}

// Another session may have since pointed the file at a different campaign; leave that one alone.
function clearActive(name: string): void {
  const pointed = readActivePointer()?.name
  if (pointed && slugify(pointed) === slugify(name)) fs.rmSync(activePointerFile, { force: true })
  activeName = null
}

/** Drops this process's remembered active campaign, so the next read takes it from the pointer file again, as a new process would. */
export function forgetActive(): void {
  activeName = undefined
}

/**
 * One-time migration of the pre-multi-campaign single data/campaign.json into the new per-name
 * store. Idempotent and cheap to call repeatedly (an fs.existsSync no-op once migrated). Refuses to
 * clobber an existing same-named campaign -- throws instead of silently overwriting, since silent
 * data loss is worse than a loud, rare conflict a human has to resolve manually (rename or delete
 * one of the two files).
 */
function migrateLegacyCampaignIfPresent(): void {
  if (!fs.existsSync(legacyCampaignFile)) {
    return
  }
  const campaign = Campaign.fromJSON(readJson<CampaignOptions>(legacyCampaignFile))
  const serialized = JSON.stringify(campaign, null, 2)
  // A crash after the write below but before the remove leaves an identical copy: finish the job.
  const alreadyMigrated = existsNamedRaw(campaign.name) &&
    isDeepStrictEqual(readJson(campaignFilePath(campaign.name)), JSON.parse(serialized))
  if (existsNamedRaw(campaign.name) && !alreadyMigrated) {
    throw new Error(
      `Legacy data/campaign.json ("${campaign.name}") conflicts with an already-saved campaign of ` +
      "the same name. Rename or delete one of them manually (data/campaign.json, or the file under " +
      "data/campaigns/) to resolve.",
    )
  }
  if (!alreadyMigrated) {
    fs.mkdirSync(campaignsDir, { recursive: true })
    atomicWriteFileSync(campaignFilePath(campaign.name), serialized)
  }
  if (!getActiveNameRaw()) {
    setActive(campaign.name)
  }
  fs.rmSync(legacyCampaignFile, { force: true })
}

export function getActiveName(): string | null {
  migrateLegacyCampaignIfPresent()
  return getActiveNameRaw()
}

/** Whether `name` is this process's active campaign (same slug, so case doesn't matter). */
export function isActive(name: string): boolean {
  const active = getActiveName()
  return !!active && slugify(active) === slugify(name)
}

export function existsNamed(name: string): boolean {
  migrateLegacyCampaignIfPresent()
  return existsNamedRaw(name)
}

/** Each loaded campaign's file mtime, so save can refuse to overwrite a write another process made since. */
const loadedAt = new WeakMap<Campaign, number>()

export function loadNamed(name: string): Campaign {
  if (!existsNamed(name)) {
    throw new Error(`No campaign named "${name}" found.`)
  }
  const file = campaignFilePath(name)
  const mtime = fs.statSync(file).mtimeMs
  const campaign = Campaign.fromJSON(readJson<CampaignOptions>(file))
  loadedAt.set(campaign, mtime)
  return campaign
}

export function deleteNamed(name: string): void {
  if (!existsNamed(name)) {
    throw new Error(`No campaign named "${name}" found.`)
  }
  fs.unlinkSync(campaignFilePath(name))
  // A later campaign of the same name must not inherit this one's fight.
  fs.rmSync(campaignEncounterFile(name), { force: true })
  if (isActive(name)) {
    clearActive(name)
  }
}

/**
 * Every saved campaign's name, current summary, and whether it's the active one, for a roster
 * listing (list_campaigns). Unreadable files are reported in `skipped` (see readAllJson).
 */
export function list(): {
  campaigns: { name: string; currentSummary: string; active: boolean }[]
  skipped: string[]
} {
  migrateLegacyCampaignIfPresent()
  const active = getActiveNameRaw()
  const { items, skipped } = readAllJson<CampaignOptions>(campaignsDir)
  return {
    campaigns: items.map(json => ({
      name: json.name,
      currentSummary: json.currentSummary ?? "",
      active: json.name === active,
    })),
    skipped,
  }
}

export function exists(): boolean {
  const name = getActiveName()
  return name !== null && existsNamed(name)
}

/** `activate: false` writes without making it the active campaign, for a save that may land after a switch_campaign. */
export function save(campaign: Campaign, activate = true): void {
  fs.mkdirSync(campaignsDir, { recursive: true })
  const file = campaignFilePath(campaign.name)
  const loaded = loadedAt.get(campaign)
  // Two sessions sharing data/: a whole-file save from a stale copy would silently drop the other's write.
  if (loaded !== undefined && fs.existsSync(file) && fs.statSync(file).mtimeMs !== loaded) {
    throw new Error(`Campaign "${campaign.name}" changed on disk since it was loaded (another session?). Nothing was saved: retry the call.`)
  }
  atomicWriteFileSync(file, JSON.stringify(campaign, null, 2))
  loadedAt.set(campaign, fs.statSync(file).mtimeMs)
  if (activate) setActive(campaign.name)
}

/** Logs a DM ruling that bypassed a rule to the active campaign, so it stays visible; a no-op with no campaign. */
export function logRuling(text: string): void {
  if (!exists()) return
  const campaign = load()
  campaign.addLogEntry(RULING_PREFIX + text)
  save(campaign)
}

export function load(): Campaign {
  const name = getActiveName()
  if (!name || !existsNamed(name)) {
    throw new Error("No active campaign. Start one with start_campaign or switch_campaign.")
  }
  return loadNamed(name)
}

/**
 * start_campaign: creates a new campaign and makes it active, seeded from campaign-seeds.json when
 * seedId is given: the villain is rolled from the seed's fitting villains (skipping `recent` ones)
 * unless bbegOverride names one (it requires seedId), plus one or two complications. Refuses a name
 * that's already taken. `picks` are the rolled rows, for the caller to remember after the save.
 */
export function startCampaign(
  name: string,
  seedId?: string,
  bbegOverride?: string,
  rng?: Rng,
  recent?: RecentPicks,
  /** Session zero, when it comes first: applied before anything is rolled, so the seed's rolls respect the lines. */
  stakes?: { stakes?: string; lines?: string[]; veils?: string[] },
  /** The chance a new arc gets a MacGuffin (default DEFAULT_MCGUFFIN_CHANCE); the seed's arc rolls it here. */
  mcguffinChance?: number,
  /** Optional campaign setting / region (e.g. "Forgotten Realms — Sword Coast"). */
  setting?: string,
): { campaign: Campaign; bbeg?: string; complications?: SeedComplication[]; mcguffin?: Omit<ReturnType<typeof rollArcMcGuffin>, "picks">; picks: Pick[] } {
  if (existsNamed(name)) {
    throw new Error(`A campaign named "${name}" already exists.`)
  }
  if (bbegOverride && !seedId) {
    throw new Error(
      "bbegOverride requires seedId -- pass a seedId from lore_list (kind campaign_seed), or omit bbegOverride to start blank.",
    )
  }
  const withStakes = (campaign: Campaign) => {
    if (stakes) campaign.setStakes(stakes)
    if (mcguffinChance !== undefined) campaign.setMcGuffinChance(mcguffinChance)
    if (setting !== undefined) campaign.setSetting(setting)
    return campaign
  }
  if (!seedId) {
    const campaign = withStakes(new Campaign({ name }))
    save(campaign)
    return { campaign, picks: [] }
  }
  const limits = withStakes(new Campaign({ name })).linesAndVeils
  const { options, bbeg, complications, picks } = rollCampaignSeed(seedId, bbegOverride, rng, recent, limits)
  const campaign = withStakes(new Campaign({ name, ...options }))
  // The seed's arc rolls for a MacGuffin in the same write, at the level the seed starts the hero.
  const { picks: mcguffinPicks, ...mcguffin } = rollArcMcGuffin(campaign, campaign.quests[0].name, findSeed(seedId).levelRange[0], { recent: section(recent ?? {}, "mcguffin") }, rng)
  save(campaign)
  return { campaign, bbeg, complications, mcguffin, picks: [...picks, ...mcguffinPicks] }
}

/** switch_campaign: makes a saved campaign active (by its stored name) and returns it. Throws if no campaign has that name. */
export function switchCampaign(name: string): Campaign {
  const campaign = loadNamed(name)
  setActive(campaign.name)
  return campaign
}
