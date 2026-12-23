/**
 * Live Exploration Atlas service backing `ui://dnd/atlas` and the travel_to / upsert_map* tools.
 * Handles secret-free player projections (stripping hidden pins/routes), cross-referencing
 * Campaign.locations & NPCs, loading optional custom map art from `campaigns/<slug>/maps/`,
 * fast stat-based hash polling, and Harptos clock integration on travel_to.
 *
 * No MCP/transport imports.
 */

import crypto from "crypto"
import fs from "fs"
import path from "path"
import {
  findConnectingRoute,
  findMap,
  findPin,
  formatTravelHours,
  type ExplorationMap,
  type MapPin,
  type MapRoute,
} from "./atlas.js"
import { worldClockView, type AdvanceWorldClockResult, type WorldClockView } from "./calendar.js"
import { isDefeatedNPC, type Campaign } from "./campaign.js"
import { exists as campaignExists, getActiveName, load as loadCampaign, slugify as slugifyCampaign } from "./campaignStore.js"
import { dataDir } from "./paths.js"
import { campaignsAssetsRoot, toKebabSlug } from "./partySheet.js"

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".svg"])

export interface AtlasPinView extends MapPin {
  locationDescription?: string
  npcsHere: { name: string; disposition: string }[]
  childMapName?: string
  isPartyHere: boolean
}

export interface AtlasRouteView extends MapRoute {
  fromName: string
  toName: string
  travelLabel: string
}

export interface AtlasMapSummary {
  id: string
  name: string
  scope: ExplorationMap["scope"]
  pinCount: number
  hasParty: boolean
  hasBackgroundImage: boolean
}

export interface AtlasMapView {
  id: string
  name: string
  scope: ExplorationMap["scope"]
  theme: NonNullable<ExplorationMap["theme"]>
  scaleLabel?: string
  parentMapId?: string
  parentMapName?: string
  hasBackgroundImage: boolean
  backgroundImageName?: string
  imageHash: string | null
  pins: AtlasPinView[]
  routes: AtlasRouteView[]
}

export interface AtlasPayload {
  hasCampaign: boolean
  unchanged?: boolean
  hash: string
  campaign?: {
    name: string
    setting: string | null
    worldClock: WorldClockView | null
  }
  hasAtlas?: boolean
  maps?: AtlasMapSummary[]
  activeMap?: AtlasMapView | null
  partyLocation?: { mapId: string; mapName: string; pinId: string; pinName: string } | null
  availableMapImages?: string[]
  message?: string
}

export interface MapImageResult {
  mapId: string
  filename: string
  mimeType: string
  imageHash: string
  dataUri: string
}

export interface TravelToInput {
  destination: string
  mapId?: string
  hours?: number
  weather?: string
  log?: boolean
  note?: string
}

export interface TravelToResult {
  map: { id: string; name: string }
  from: { id: string; name: string } | null
  to: { id: string; name: string }
  routeUsed: { label?: string; kind: MapRoute["kind"]; travelHours?: number; notes?: string } | null
  travelHours: number
  travelLabel: string
  recommendedEncounterChecks: number
  time?: WorldClockView
  crossedFestivals?: string[]
  seasonChanged?: AdvanceWorldClockResult["seasonChanged"]
  yearChanged?: AdvanceWorldClockResult["yearChanged"]
  logged?: { timestamp: string; text: string }
}

export function mapsDirForCampaign(campaignName: string): string {
  return path.join(campaignsAssetsRoot(), toKebabSlug(campaignName), "maps")
}

function statToken(filePath: string): string {
  try {
    const st = fs.statSync(filePath)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return "missing"
  }
}

function resolveSafeInside(rootDir: string, relativePath: string): string | null {
  const resolvedRoot = path.resolve(rootDir)
  const target = path.resolve(resolvedRoot, relativePath)
  const rel = path.relative(resolvedRoot, target)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null
  return target
}

function mimeForImagePath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".webp") return "image/webp"
  if (ext === ".svg") return "image/svg+xml"
  return "image/jpeg"
}

export function listAvailableMapImages(campaignName: string): string[] {
  const dir = mapsDirForCampaign(campaignName)
  if (!fs.existsSync(dir)) return []
  try {
    return fs
      .readdirSync(dir)
      .filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase()))
      .sort()
  } catch {
    return []
  }
}

function resolveMapImageFile(campaignName: string, backgroundImage: string | undefined): string | null {
  if (!backgroundImage) return null
  const dir = mapsDirForCampaign(campaignName)
  const candidate = resolveSafeInside(dir, backgroundImage)
  if (!candidate || !fs.existsSync(candidate)) return null
  if (!IMAGE_EXTS.has(path.extname(candidate).toLowerCase())) return null
  return candidate
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function matchesWholePhrase(haystack: string, phrase: string): boolean {
  const clean = phrase.trim()
  if (!clean) return false
  return new RegExp(`(?<![a-z0-9])${escapeRegExp(clean)}(?![a-z0-9])`, "i").test(haystack)
}

function matchLinkedLocation(locations: Campaign["locations"], pinName: string) {
  const nameLower = pinName.trim().toLowerCase()
  const exact = locations.find(l => l.name.trim().toLowerCase() === nameLower)
  if (exact) return exact
  return locations.find(l => {
    const locClean = l.name.trim()
    const shorter = locClean.length <= pinName.trim().length ? locClean : pinName.trim()
    if (shorter.length < 4) return false
    return matchesWholePhrase(locClean, pinName) || matchesWholePhrase(pinName, locClean)
  })
}

function stripDepartedClauses(lastSeen: string): string {
  return lastSeen
    .replace(/\b(?:left|departed|fled|leaving)\s+[^.,;]+?(?=\s+(?:heading|headed|bound|for|to|toward|towards)\b|[.,;]|$)/gi, " ")
    .replace(/\bfrom\s+[^.,;]+?(?=\s+(?:to|toward|towards|for)\b)/gi, " ")
}

function isNpcAtLocation(lastSeen: string | undefined, candidateNames: string[]): boolean {
  if (!lastSeen || !lastSeen.trim()) return false
  const cleaned = stripDepartedClauses(lastSeen)
  return candidateNames.some(name => name.trim().length >= 3 && matchesWholePhrase(cleaned, name))
}

function isMapVisibleToPlayer(map: ExplorationMap, atlas: NonNullable<Campaign["atlas"]>): boolean {
  if (atlas.partyLocation?.mapId === map.id) return true
  if (map.pins.length === 0) return true
  return map.pins.some(p => p.status !== "hidden")
}

/** Fast fingerprint of active campaign JSON + any map background image stats + requested map tab. */
export function computeAtlasHash(requestedMapId?: string): string {
  const h = crypto.createHash("sha1")
  const activePointerFile = path.join(dataDir, "active-campaign.json")
  h.update("ptr:").update(statToken(activePointerFile))

  const activeName = getActiveName()
  if (!activeName) {
    h.update("|none")
    return h.digest("hex").slice(0, 16)
  }

  const campaignFile = path.join(dataDir, "campaigns", `${slugifyCampaign(activeName)}.json`)
  h.update("|camp:").update(activeName).update(":").update(statToken(campaignFile))

  const mapsDir = mapsDirForCampaign(activeName)
  if (fs.existsSync(mapsDir)) {
    for (const file of listAvailableMapImages(activeName)) {
      h.update("|img:").update(file).update(":").update(statToken(path.join(mapsDir, file)))
    }
  }
  if (requestedMapId) {
    h.update("|req:").update(requestedMapId.trim().toLowerCase())
  }
  return h.digest("hex").slice(0, 16)
}

function buildMapView(campaign: Campaign, map: ExplorationMap): AtlasMapView {
  const atlas = campaign.atlas!
  const visiblePins = map.pins.filter(p => p.status !== "hidden")
  const visibleIds = new Set(visiblePins.map(p => p.id))
  const livingNpcs = campaign.npcs.filter(n => !isDefeatedNPC(n))

  const pins: AtlasPinView[] = visiblePins.map(p => {
    const linkedLoc = matchLinkedLocation(campaign.locations, p.name)
    const candidateNames = linkedLoc ? [p.name, linkedLoc.name] : [p.name]
    const npcsHere = livingNpcs
      .filter(n => isNpcAtLocation(n.lastSeen, candidateNames))
      .map(n => ({
        name: n.nameKnown === false ? (n.alias?.trim() || "Unnamed stranger") : n.name,
        disposition: n.disposition,
      }))
    const rawChildMap = p.childMapId ? atlas.maps.find(m => m.id === p.childMapId) : undefined
    const visibleChildMap = rawChildMap && isMapVisibleToPlayer(rawChildMap, atlas) ? rawChildMap : undefined
    const isPartyHere = atlas.partyLocation?.mapId === map.id && atlas.partyLocation?.pinId === p.id
    const { childMapId: _rawChildId, ...pinBase } = p
    return {
      ...pinBase,
      ...(visibleChildMap ? { childMapId: visibleChildMap.id, childMapName: visibleChildMap.name } : {}),
      ...(linkedLoc?.description ? { locationDescription: linkedLoc.description } : {}),
      npcsHere,
      isPartyHere,
    }
  })

  const pinNameById = new Map(visiblePins.map(p => [p.id, p.name]))
  const routes: AtlasRouteView[] = map.routes
    .filter(r => r.discovered !== false && visibleIds.has(r.from) && visibleIds.has(r.to))
    .map(r => ({
      ...r,
      fromName: pinNameById.get(r.from) ?? r.from,
      toName: pinNameById.get(r.to) ?? r.to,
      travelLabel: formatTravelHours(r.travelHours),
    }))

  const imgPath = resolveMapImageFile(campaign.name, map.backgroundImage)
  const imageHash = imgPath
    ? crypto.createHash("sha1").update(statToken(imgPath)).digest("hex").slice(0, 12)
    : null
  const rawParentMap = map.parentMapId ? atlas.maps.find(m => m.id === map.parentMapId) : undefined
  const parentMap = rawParentMap && isMapVisibleToPlayer(rawParentMap, atlas) ? rawParentMap : undefined

  return {
    id: map.id,
    name: map.name,
    scope: map.scope,
    theme: map.theme ?? "parchment",
    ...(map.scaleLabel ? { scaleLabel: map.scaleLabel } : {}),
    ...(parentMap ? { parentMapId: parentMap.id, parentMapName: parentMap.name } : {}),
    hasBackgroundImage: imgPath !== null,
    ...(map.backgroundImage ? { backgroundImageName: map.backgroundImage } : {}),
    imageHash,
    pins,
    routes,
  }
}

/** Builds the secret-free player Atlas payload for `ui://dnd/atlas` and `get_world_map`. */
export function buildAtlasPayload(options: { sinceHash?: string; mapId?: string; fallbackToActive?: boolean } = {}): AtlasPayload {
  const hash = computeAtlasHash(options.mapId)
  if (options.sinceHash && options.sinceHash === hash) {
    return { hasCampaign: campaignExists(), unchanged: true, hash }
  }
  if (!campaignExists()) {
    return {
      hasCampaign: false,
      hash,
      message: "No active campaign yet. Start one with start_campaign or switch_campaign.",
    }
  }

  const campaign = loadCampaign()
  const availableMapImages = listAvailableMapImages(campaign.name)
  const baseCampaign = {
    name: campaign.name,
    setting: campaign.setting ?? null,
    worldClock: campaign.worldClock ? worldClockView(campaign.worldClock) : null,
  }

  if (!campaign.atlas || campaign.atlas.maps.length === 0) {
    return {
      hasCampaign: true,
      hasAtlas: false,
      hash,
      campaign: baseCampaign,
      maps: [],
      activeMap: null,
      partyLocation: null,
      availableMapImages,
      message: "No exploration maps yet. Ask the DM to create one with upsert_map, upsert_map_pin, and upsert_map_route.",
    }
  }

  const atlas = campaign.atlas
  const visibleMaps = atlas.maps.filter(m => isMapVisibleToPlayer(m, atlas))
  if (visibleMaps.length === 0) {
    return {
      hasCampaign: true,
      hasAtlas: false,
      hash,
      campaign: baseCampaign,
      maps: [],
      activeMap: null,
      partyLocation: null,
      availableMapImages,
      message: "No exploration maps revealed yet.",
    }
  }

  let selectedMap: ExplorationMap
  if (options.mapId) {
    if (options.fallbackToActive) {
      try {
        const candidate = findMap(atlas, options.mapId)
        selectedMap = isMapVisibleToPlayer(candidate, atlas) ? candidate : (visibleMaps.find(m => m.id === atlas.activeMapId) ?? visibleMaps[0])
      } catch {
        selectedMap = visibleMaps.find(m => m.id === atlas.activeMapId) ?? visibleMaps[0]
      }
    } else {
      const candidate = findMap(atlas, options.mapId)
      if (!isMapVisibleToPlayer(candidate, atlas)) {
        throw new Error(`Map "${options.mapId}" has not been revealed yet.`)
      }
      selectedMap = candidate
    }
  } else {
    selectedMap = visibleMaps.find(m => m.id === atlas.activeMapId) ?? visibleMaps[0]
  }

  const maps: AtlasMapSummary[] = visibleMaps.map(m => ({
    id: m.id,
    name: m.name,
    scope: m.scope,
    pinCount: m.pins.filter(p => p.status !== "hidden").length,
    hasParty: atlas.partyLocation?.mapId === m.id,
    hasBackgroundImage: resolveMapImageFile(campaign.name, m.backgroundImage) !== null,
  }))

  let partyLocation: AtlasPayload["partyLocation"] = null
  if (atlas.partyLocation) {
    const pm = atlas.maps.find(m => m.id === atlas.partyLocation!.mapId)
    const pp = pm?.pins.find(p => p.id === atlas.partyLocation!.pinId)
    if (pm && pp) {
      partyLocation = { mapId: pm.id, mapName: pm.name, pinId: pp.id, pinName: pp.name }
    }
  }

  return {
    hasCampaign: true,
    hasAtlas: true,
    hash,
    campaign: baseCampaign,
    maps,
    activeMap: buildMapView(campaign, selectedMap),
    partyLocation,
    availableMapImages,
  }
}

/** Loads a map's custom background image from `campaigns/<campaign-slug>/maps/` as a data URI. */
export function loadMapBackgroundImage(mapId?: string): MapImageResult {
  if (!campaignExists()) throw new Error("No active campaign.")
  const campaign = loadCampaign()
  if (!campaign.atlas) throw new Error("No exploration maps exist in this campaign.")
  const map = findMap(campaign.atlas, mapId)
  const imgPath = resolveMapImageFile(campaign.name, map.backgroundImage)
  if (!imgPath) {
    throw new Error(`No custom map image found for "${map.name}" (expected under campaigns/${toKebabSlug(campaign.name)}/maps/).`)
  }
  const mimeType = mimeForImagePath(imgPath)
  const imageHash = crypto.createHash("sha1").update(statToken(imgPath)).digest("hex").slice(0, 12)
  const dataUri = `data:${mimeType};base64,${fs.readFileSync(imgPath).toString("base64")}`
  return {
    mapId: map.id,
    filename: map.backgroundImage!,
    mimeType,
    imageHash,
    dataUri,
  }
}

/**
 * Moves the party pin to `destination`, upgrades the destination to "visited", marks any traversed route
 * discovered, advances the Harptos worldClock if initialized and travel takes time, and logs the journey.
 */
export function travelPartyTo(campaign: Campaign, input: TravelToInput): TravelToResult {
  if (!campaign.atlas || campaign.atlas.maps.length === 0) {
    throw new Error("No exploration maps exist yet. Create one with upsert_map and upsert_map_pin first.")
  }
  if (input.hours !== undefined && (!Number.isFinite(input.hours) || input.hours < 0)) {
    throw new Error(`hours must be a non-negative number, got ${input.hours}.`)
  }

  const atlas = campaign.atlas
  let targetMap: ExplorationMap
  let destPin: MapPin

  if (input.mapId) {
    targetMap = findMap(atlas, input.mapId)
    destPin = findPin(targetMap, input.destination)
  } else {
    // Prefer active map first; fall back to searching across other maps cleanly.
    const activeMap = findMap(atlas)
    try {
      destPin = findPin(activeMap, input.destination)
      targetMap = activeMap
    } catch {
      let found: { map: ExplorationMap; pin: MapPin } | null = null
      for (const m of atlas.maps) {
        if (m.id === activeMap.id) continue
        try {
          found = { map: m, pin: findPin(m, input.destination) }
          break
        } catch {
          // continue searching
        }
      }
      if (!found) {
        // Re-throw the helpful active-map error
        destPin = findPin(activeMap, input.destination)
        targetMap = activeMap
      } else {
        targetMap = found.map
        destPin = found.pin
      }
    }
  }

  const prevLoc = atlas.partyLocation
  const prevMap = prevLoc ? atlas.maps.find(m => m.id === prevLoc.mapId) : undefined
  const prevPin = prevMap?.pins.find(p => p.id === prevLoc?.pinId) ?? null
  const sameMap = prevMap?.id === targetMap.id

  const route = sameMap && prevPin && prevPin.id !== destPin.id
    ? findConnectingRoute(targetMap, prevPin.id, destPin.id)
    : undefined

  if (route) route.discovered = true
  destPin.status = "visited"
  atlas.partyLocation = { mapId: targetMap.id, pinId: destPin.id }
  atlas.activeMapId = targetMap.id

  const travelHours = input.hours ?? route?.travelHours ?? 0
  const travelMinutes = Math.round(travelHours * 60)
  const travelLabel = travelMinutes > 0 ? formatTravelHours(travelHours) : "instant"

  let clockResult: AdvanceWorldClockResult | undefined
  if (campaign.worldClock && travelMinutes > 0) {
    clockResult = campaign.advanceWorldClock({
      minutes: travelMinutes,
      ...(input.weather !== undefined ? { weather: input.weather } : {}),
    })
  } else if (campaign.worldClock && input.weather !== undefined) {
    campaign.setWorldClock({ weather: input.weather })
  }

  const recommendedEncounterChecks = travelHours >= 1 ? Math.max(1, Math.round(travelHours / 4)) : 0

  let logged: { timestamp: string; text: string } | undefined
  if (input.log !== false) {
    const timePrefix = clockResult
      ? `[${clockResult.view.formatted}] `
      : campaign.worldClock
        ? `[${worldClockView(campaign.worldClock).formatted}] `
        : ""
    const fromPart = prevPin && prevPin.id !== destPin.id ? `from ${prevPin.name} ` : ""
    const viaPart = route?.label ? ` via ${route.label}` : ""
    const durPart = travelMinutes > 0 ? ` (${travelLabel})` : ""
    const extra = input.note?.trim() ? ` — ${input.note.trim()}` : ""
    logged = campaign.addLogEntry(`${timePrefix}Traveled ${fromPart}to ${destPin.name}${viaPart}${durPart}.${extra}`)
  }

  return {
    map: { id: targetMap.id, name: targetMap.name },
    from: prevPin ? { id: prevPin.id, name: prevPin.name } : null,
    to: { id: destPin.id, name: destPin.name },
    routeUsed: route
      ? {
          ...(route.label ? { label: route.label } : {}),
          kind: route.kind,
          ...(route.travelHours !== undefined ? { travelHours: route.travelHours } : {}),
          ...(route.notes ? { notes: route.notes } : {}),
        }
      : null,
    travelHours,
    travelLabel,
    recommendedEncounterChecks,
    ...(clockResult
      ? {
          time: clockResult.view,
          ...(clockResult.crossedFestivals.length ? { crossedFestivals: clockResult.crossedFestivals } : {}),
          ...(clockResult.seasonChanged ? { seasonChanged: clockResult.seasonChanged } : {}),
          ...(clockResult.yearChanged ? { yearChanged: clockResult.yearChanged } : {}),
        }
      : {}),
    ...(logged ? { logged } : {}),
  }
}
