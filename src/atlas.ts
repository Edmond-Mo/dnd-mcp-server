/**
 * Exploration Pointcrawl Atlas engine (multiple nested maps, normalized 0..100 pins,
 * routes with travel hours, discovery fog, and party position tracking).
 * Supports both built-in procedural parchment SVG maps and optional custom map art.
 *
 * Pure module: no MCP, campaignStore, or filesystem imports.
 */

import { fuzzyMatch } from "./fuzzyMatch.js"

export const MAP_SCOPES = ["world", "region", "local", "dungeon"] as const
export type MapScope = (typeof MAP_SCOPES)[number]

export const MAP_THEMES = ["parchment", "fen", "underdark", "frost"] as const
export type MapTheme = (typeof MAP_THEMES)[number]

export const MAP_PIN_KINDS = [
  "city",
  "town",
  "village",
  "tavern",
  "keep",
  "temple",
  "ruin",
  "dungeon",
  "cave",
  "camp",
  "landmark",
  "hazard",
  "port",
  "wilds",
] as const
export type MapPinKind = (typeof MAP_PIN_KINDS)[number]

export const PIN_DISCOVERY_STATES = ["visited", "known", "rumored", "hidden"] as const
export type PinDiscovery = (typeof PIN_DISCOVERY_STATES)[number]

export const ROUTE_KINDS = ["road", "trail", "water", "secret", "dangerous"] as const
export type RouteKind = (typeof ROUTE_KINDS)[number]

export interface MapWaypoint {
  x: number
  y: number
}

export interface MapPin {
  id: string
  name: string
  /** Normalized horizontal coordinate, 0..100 (% of map width). */
  x: number
  /** Normalized vertical coordinate, 0..100 (% of map height). */
  y: number
  kind: MapPinKind
  /** visited | known | rumored | hidden (hidden is DM-only and never shown in player atlas). */
  status: PinDiscovery
  summary?: string
  /** Optional zoom-in link to a local/dungeon map id. */
  childMapId?: string
}

export interface MapRoute {
  id: string
  from: string
  to: string
  kind: RouteKind
  /** Travel time in hours (supports fractional hours, e.g. 0.5 = 30 min, 24 = 1 day). */
  travelHours?: number
  label?: string
  notes?: string
  /** Default true. */
  bidirectional?: boolean
  /** Default true; false hides secret routes from the player atlas until discovered. */
  discovered?: boolean
  /** Optional intermediate curve points (0..100). */
  waypoints?: MapWaypoint[]
}

export interface ExplorationMap {
  id: string
  name: string
  scope: MapScope
  theme?: MapTheme
  scaleLabel?: string
  /** Optional relative image filename inside `campaigns/<campaign-slug>/maps/`, e.g. "gallowmere_fen.jpg". */
  backgroundImage?: string
  parentMapId?: string
  pins: MapPin[]
  routes: MapRoute[]
}

export interface CampaignAtlas {
  activeMapId: string
  partyLocation?: { mapId: string; pinId: string }
  maps: ExplorationMap[]
}

export interface UpsertMapInput {
  id?: string
  name: string
  scope?: MapScope
  theme?: MapTheme
  scaleLabel?: string
  backgroundImage?: string
  parentMapId?: string
  setActive?: boolean
}

export interface UpsertPinInput {
  mapId?: string
  id?: string
  name: string
  x?: number
  y?: number
  kind?: MapPinKind
  status?: PinDiscovery
  summary?: string
  childMapId?: string
  setPartyHere?: boolean
}

export interface UpsertRouteInput {
  mapId?: string
  from: string
  to: string
  kind?: RouteKind
  travelHours?: number
  label?: string
  notes?: string
  bidirectional?: boolean
  discovered?: boolean
  waypoints?: MapWaypoint[]
}

export function slugifyAtlasId(name: string): string {
  const slug = name
    .trim()
    .replace(/['’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  if (!slug) throw new Error(`Map/pin identifier "${name}" must contain at least one letter or digit.`)
  return slug
}

function clampCoord(val: number, axis: "x" | "y"): number {
  if (!Number.isFinite(val)) throw new Error(`${axis} must be a finite number.`)
  return Math.round(Math.min(100, Math.max(0, val)) * 100) / 100
}

function normalizeWaypoints(raw: unknown): MapWaypoint[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const pts: MapWaypoint[] = []
  for (const pt of raw) {
    if (pt && typeof pt === "object" && typeof (pt as MapWaypoint).x === "number" && typeof (pt as MapWaypoint).y === "number") {
      if (Number.isFinite((pt as MapWaypoint).x) && Number.isFinite((pt as MapWaypoint).y)) {
        pts.push({
          x: Math.round(Math.min(100, Math.max(0, (pt as MapWaypoint).x)) * 100) / 100,
          y: Math.round(Math.min(100, Math.max(0, (pt as MapWaypoint).y)) * 100) / 100,
        })
      }
    }
  }
  return pts.length ? pts : undefined
}

/** Makes a saved CampaignAtlas safe to use; returns undefined when empty or invalid. */
export function normalizeAtlas(raw: Partial<CampaignAtlas> | undefined): CampaignAtlas | undefined {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.maps) || raw.maps.length === 0) return undefined
  const maps: ExplorationMap[] = []
  const seenMapIds = new Set<string>()

  for (const m of raw.maps) {
    if (!m || typeof m !== "object" || typeof m.name !== "string" || !m.name.trim()) continue
    let id: string
    try {
      id = typeof m.id === "string" && m.id.trim() ? slugifyAtlasId(m.id) : slugifyAtlasId(m.name)
    } catch {
      continue
    }
    if (seenMapIds.has(id)) continue
    seenMapIds.add(id)

    const scope: MapScope = MAP_SCOPES.includes(m.scope as MapScope) ? (m.scope as MapScope) : "region"
    const theme: MapTheme | undefined = MAP_THEMES.includes(m.theme as MapTheme) ? (m.theme as MapTheme) : undefined
    const scaleLabel = typeof m.scaleLabel === "string" && m.scaleLabel.trim() ? m.scaleLabel.trim() : undefined
    const backgroundImage = typeof m.backgroundImage === "string" && m.backgroundImage.trim() ? m.backgroundImage.trim() : undefined
    const parentMapId = typeof m.parentMapId === "string" && m.parentMapId.trim() ? slugifyAtlasId(m.parentMapId) : undefined

    const pins: MapPin[] = []
    const seenPinIds = new Set<string>()
    for (const p of Array.isArray(m.pins) ? m.pins : []) {
      if (!p || typeof p !== "object" || typeof p.name !== "string" || !p.name.trim()) continue
      let pid: string
      try {
        pid = typeof p.id === "string" && p.id.trim() ? slugifyAtlasId(p.id) : slugifyAtlasId(p.name)
      } catch {
        continue
      }
      if (seenPinIds.has(pid)) continue
      seenPinIds.add(pid)
      const x = typeof p.x === "number" && Number.isFinite(p.x) ? Math.round(Math.min(100, Math.max(0, p.x)) * 100) / 100 : 50
      const y = typeof p.y === "number" && Number.isFinite(p.y) ? Math.round(Math.min(100, Math.max(0, p.y)) * 100) / 100 : 50
      const kind: MapPinKind = MAP_PIN_KINDS.includes(p.kind as MapPinKind) ? (p.kind as MapPinKind) : "landmark"
      const status: PinDiscovery = PIN_DISCOVERY_STATES.includes(p.status as PinDiscovery) ? (p.status as PinDiscovery) : "known"
      const summary = typeof p.summary === "string" && p.summary.trim() ? p.summary.trim() : undefined
      const childMapId = typeof p.childMapId === "string" && p.childMapId.trim() ? slugifyAtlasId(p.childMapId) : undefined
      pins.push({
        id: pid,
        name: p.name.trim(),
        x,
        y,
        kind,
        status,
        ...(summary ? { summary } : {}),
        ...(childMapId ? { childMapId } : {}),
      })
    }

    const routes: MapRoute[] = []
    const seenRouteIds = new Set<string>()
    for (const r of Array.isArray(m.routes) ? m.routes : []) {
      if (!r || typeof r !== "object" || typeof r.from !== "string" || typeof r.to !== "string") continue
      if (!seenPinIds.has(r.from) || !seenPinIds.has(r.to) || r.from === r.to) continue
      const rid = typeof r.id === "string" && r.id.trim() ? r.id.trim() : routeKey(r.from, r.to, r.bidirectional !== false)
      if (seenRouteIds.has(rid)) continue
      seenRouteIds.add(rid)
      const kind: RouteKind = ROUTE_KINDS.includes(r.kind as RouteKind) ? (r.kind as RouteKind) : "trail"
      const travelHours = typeof r.travelHours === "number" && Number.isFinite(r.travelHours) && r.travelHours >= 0 ? r.travelHours : undefined
      const label = typeof r.label === "string" && r.label.trim() ? r.label.trim() : undefined
      const notes = typeof r.notes === "string" && r.notes.trim() ? r.notes.trim() : undefined
      const waypoints = normalizeWaypoints(r.waypoints)
      routes.push({
        id: rid,
        from: r.from,
        to: r.to,
        kind,
        ...(travelHours !== undefined ? { travelHours } : {}),
        ...(label ? { label } : {}),
        ...(notes ? { notes } : {}),
        bidirectional: r.bidirectional !== false,
        discovered: r.discovered !== false,
        ...(waypoints ? { waypoints } : {}),
      })
    }

    maps.push({
      id,
      name: m.name.trim(),
      scope,
      ...(theme ? { theme } : {}),
      ...(scaleLabel ? { scaleLabel } : {}),
      ...(backgroundImage ? { backgroundImage } : {}),
      ...(parentMapId ? { parentMapId } : {}),
      pins,
      routes,
    })
  }

  if (maps.length === 0) return undefined
  const activeMapId =
    typeof raw.activeMapId === "string" && maps.some(m => m.id === raw.activeMapId)
      ? raw.activeMapId
      : maps[0].id

  let partyLocation: CampaignAtlas["partyLocation"]
  if (raw.partyLocation && typeof raw.partyLocation === "object") {
    const pm = maps.find(m => m.id === raw.partyLocation!.mapId)
    if (pm && pm.pins.some(p => p.id === raw.partyLocation!.pinId)) {
      partyLocation = { mapId: pm.id, pinId: raw.partyLocation.pinId }
    }
  }

  return {
    activeMapId,
    ...(partyLocation ? { partyLocation } : {}),
    maps,
  }
}

export function routeKey(fromId: string, toId: string, bidirectional = true): string {
  if (bidirectional) {
    const [a, b] = [fromId, toId].sort()
    return `${a}--${b}`
  }
  return `${fromId}->${toId}`
}

export function findMap(atlas: CampaignAtlas, idOrName?: string): ExplorationMap {
  if (!idOrName) {
    const active = atlas.maps.find(m => m.id === atlas.activeMapId) ?? atlas.maps[0]
    if (!active) throw new Error("No exploration maps exist yet. Create one with upsert_map.")
    return active
  }
  const needle = idOrName.trim().toLowerCase()
  const exact = atlas.maps.find(m => m.id === needle || m.name.toLowerCase() === needle)
  if (exact) return exact
  const slugNeedle = (() => { try { return slugifyAtlasId(idOrName) } catch { return "" } })()
  const bySlug = slugNeedle ? atlas.maps.find(m => m.id === slugNeedle) : undefined
  if (bySlug) return bySlug
  const near = fuzzyMatch(idOrName, atlas.maps.map(m => m.name))
  if (near) return atlas.maps.find(m => m.name === near)!
  throw new Error(`Map "${idOrName}" not found. Available maps: ${atlas.maps.map(m => `"${m.name}" (${m.id})`).join(", ") || "none"}.`)
}

export function findPin(map: ExplorationMap, idOrName: string): MapPin {
  const needle = idOrName.trim().toLowerCase()
  const exact = map.pins.find(p => p.id === needle || p.name.toLowerCase() === needle)
  if (exact) return exact
  const slugNeedle = (() => { try { return slugifyAtlasId(idOrName) } catch { return "" } })()
  const bySlug = slugNeedle ? map.pins.find(p => p.id === slugNeedle) : undefined
  if (bySlug) return bySlug
  const near = fuzzyMatch(idOrName, map.pins.map(p => p.name))
  if (near) return map.pins.find(p => p.name === near)!
  throw new Error(`Pin "${idOrName}" not found on "${map.name}". Pins: ${map.pins.map(p => `"${p.name}"`).join(", ") || "none"}.`)
}

export function findConnectingRoute(map: ExplorationMap, fromPinId: string, toPinId: string): MapRoute | undefined {
  return map.routes.find(
    r =>
      (r.from === fromPinId && r.to === toPinId) ||
      (r.bidirectional !== false && r.from === toPinId && r.to === fromPinId),
  )
}

export function upsertAtlasMap(
  atlas: CampaignAtlas | undefined,
  input: UpsertMapInput,
): { atlas: CampaignAtlas; map: ExplorationMap; created: boolean } {
  const id = input.id ? slugifyAtlasId(input.id) : slugifyAtlasId(input.name)
  const existingAtlas: CampaignAtlas = atlas ?? { activeMapId: id, maps: [] }
  const existing = existingAtlas.maps.find(m => m.id === id || m.name.toLowerCase() === input.name.trim().toLowerCase())

  if (existing) {
    existing.name = input.name.trim()
    if (input.scope !== undefined) existing.scope = input.scope
    if (input.theme !== undefined) existing.theme = input.theme
    if (input.scaleLabel !== undefined) {
      const s = input.scaleLabel.trim()
      if (s) existing.scaleLabel = s
      else delete existing.scaleLabel
    }
    if (input.backgroundImage !== undefined) {
      const b = input.backgroundImage.trim()
      if (b) existing.backgroundImage = b
      else delete existing.backgroundImage
    }
    if (input.parentMapId !== undefined) {
      const p = input.parentMapId.trim()
      if (p) existing.parentMapId = slugifyAtlasId(p)
      else delete existing.parentMapId
    }
    if (input.setActive) existingAtlas.activeMapId = existing.id
    return { atlas: existingAtlas, map: existing, created: false }
  }

  const createdMap: ExplorationMap = {
    id,
    name: input.name.trim(),
    scope: input.scope ?? "region",
    ...(input.theme ? { theme: input.theme } : {}),
    ...(input.scaleLabel?.trim() ? { scaleLabel: input.scaleLabel.trim() } : {}),
    ...(input.backgroundImage?.trim() ? { backgroundImage: input.backgroundImage.trim() } : {}),
    ...(input.parentMapId?.trim() ? { parentMapId: slugifyAtlasId(input.parentMapId) } : {}),
    pins: [],
    routes: [],
  }
  existingAtlas.maps.push(createdMap)
  if (input.setActive || existingAtlas.maps.length === 1) {
    existingAtlas.activeMapId = createdMap.id
  }
  return { atlas: existingAtlas, map: createdMap, created: true }
}

export function removeAtlasMap(atlas: CampaignAtlas | undefined, idOrName: string): { atlas: CampaignAtlas | undefined; removed: ExplorationMap } {
  if (!atlas) throw new Error("No exploration maps exist yet.")
  const target = findMap(atlas, idOrName)
  atlas.maps = atlas.maps.filter(m => m.id !== target.id)
  if (atlas.partyLocation?.mapId === target.id) delete atlas.partyLocation
  // Clean up dangling parentMapId/childMapId references
  for (const m of atlas.maps) {
    if (m.parentMapId === target.id) delete m.parentMapId
    for (const p of m.pins) {
      if (p.childMapId === target.id) delete p.childMapId
    }
  }
  if (atlas.maps.length === 0) return { atlas: undefined, removed: target }
  if (atlas.activeMapId === target.id) atlas.activeMapId = atlas.maps[0].id
  return { atlas, removed: target }
}

export function upsertAtlasPin(
  atlas: CampaignAtlas | undefined,
  input: UpsertPinInput,
): { atlas: CampaignAtlas; map: ExplorationMap; pin: MapPin; created: boolean } {
  if (!atlas) throw new Error("No exploration maps exist yet. Create a map with upsert_map first.")
  const map = findMap(atlas, input.mapId)
  const wantedId = input.id ? slugifyAtlasId(input.id) : slugifyAtlasId(input.name)
  const existing = map.pins.find(p => p.id === wantedId || p.name.toLowerCase() === input.name.trim().toLowerCase())

  if (existing) {
    existing.name = input.name.trim()
    if (input.x !== undefined) existing.x = clampCoord(input.x, "x")
    if (input.y !== undefined) existing.y = clampCoord(input.y, "y")
    if (input.kind !== undefined) existing.kind = input.kind
    if (input.status !== undefined) existing.status = input.status
    if (input.summary !== undefined) {
      const s = input.summary.trim()
      if (s) existing.summary = s
      else delete existing.summary
    }
    if (input.childMapId !== undefined) {
      const c = input.childMapId.trim()
      if (c) existing.childMapId = slugifyAtlasId(c)
      else delete existing.childMapId
    }
    if (input.setPartyHere) {
      atlas.partyLocation = { mapId: map.id, pinId: existing.id }
      atlas.activeMapId = map.id
      if (existing.status === "rumored" || existing.status === "hidden") existing.status = "visited"
    }
    return { atlas, map, pin: existing, created: false }
  }

  if (input.x === undefined || input.y === undefined) {
    throw new Error(`Creating pin "${input.name}" requires x and y coordinates (0-100).`)
  }
  const pin: MapPin = {
    id: wantedId,
    name: input.name.trim(),
    x: clampCoord(input.x, "x"),
    y: clampCoord(input.y, "y"),
    kind: input.kind ?? "landmark",
    status: input.setPartyHere ? "visited" : (input.status ?? "known"),
    ...(input.summary?.trim() ? { summary: input.summary.trim() } : {}),
    ...(input.childMapId?.trim() ? { childMapId: slugifyAtlasId(input.childMapId) } : {}),
  }
  map.pins.push(pin)
  if (input.setPartyHere) {
    atlas.partyLocation = { mapId: map.id, pinId: pin.id }
    atlas.activeMapId = map.id
  }
  return { atlas, map, pin, created: true }
}

export function removeAtlasPin(
  atlas: CampaignAtlas | undefined,
  nameOrId: string,
  mapId?: string,
): { map: ExplorationMap; removed: MapPin } {
  if (!atlas) throw new Error("No exploration maps exist yet.")
  const map = findMap(atlas, mapId)
  const target = findPin(map, nameOrId)
  map.pins = map.pins.filter(p => p.id !== target.id)
  map.routes = map.routes.filter(r => r.from !== target.id && r.to !== target.id)
  if (atlas.partyLocation?.mapId === map.id && atlas.partyLocation.pinId === target.id) {
    delete atlas.partyLocation
  }
  return { map, removed: target }
}

export function upsertAtlasRoute(
  atlas: CampaignAtlas | undefined,
  input: UpsertRouteInput,
): { map: ExplorationMap; route: MapRoute; created: boolean } {
  if (!atlas) throw new Error("No exploration maps exist yet. Create a map with upsert_map first.")
  const map = findMap(atlas, input.mapId)
  const fromPin = findPin(map, input.from)
  const toPin = findPin(map, input.to)
  if (fromPin.id === toPin.id) throw new Error("A route must connect two different pins.")

  if (input.travelHours !== undefined && (!Number.isFinite(input.travelHours) || input.travelHours < 0)) {
    throw new Error(`travelHours must be a non-negative number, got ${input.travelHours}.`)
  }

  const existing = map.routes.find(
    r =>
      (r.from === fromPin.id && r.to === toPin.id) ||
      (r.bidirectional !== false && input.bidirectional !== false && r.from === toPin.id && r.to === fromPin.id),
  )

  if (existing) {
    if (input.kind !== undefined) existing.kind = input.kind
    if (input.travelHours !== undefined) existing.travelHours = input.travelHours
    if (input.label !== undefined) {
      const l = input.label.trim()
      if (l) existing.label = l
      else delete existing.label
    }
    if (input.notes !== undefined) {
      const n = input.notes.trim()
      if (n) existing.notes = n
      else delete existing.notes
    }
    if (input.bidirectional !== undefined) existing.bidirectional = input.bidirectional
    if (input.discovered !== undefined) existing.discovered = input.discovered
    if (input.waypoints !== undefined) {
      const wp = normalizeWaypoints(input.waypoints)
      if (wp) existing.waypoints = wp
      else delete existing.waypoints
    }
    return { map, route: existing, created: false }
  }

  const bidirectional = input.bidirectional ?? true
  const route: MapRoute = {
    id: routeKey(fromPin.id, toPin.id, bidirectional),
    from: fromPin.id,
    to: toPin.id,
    kind: input.kind ?? "trail",
    ...(input.travelHours !== undefined ? { travelHours: input.travelHours } : {}),
    ...(input.label?.trim() ? { label: input.label.trim() } : {}),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    bidirectional,
    discovered: input.discovered ?? true,
    ...(input.waypoints ? { waypoints: normalizeWaypoints(input.waypoints) } : {}),
  }
  map.routes.push(route)
  return { map, route, created: true }
}

export function removeAtlasRoute(
  atlas: CampaignAtlas | undefined,
  from: string,
  to: string,
  mapId?: string,
): { map: ExplorationMap; removed: MapRoute } {
  if (!atlas) throw new Error("No exploration maps exist yet.")
  const map = findMap(atlas, mapId)
  const fromPin = findPin(map, from)
  const toPin = findPin(map, to)
  const idx = map.routes.findIndex(
    r =>
      (r.from === fromPin.id && r.to === toPin.id) ||
      (r.bidirectional !== false && r.from === toPin.id && r.to === fromPin.id),
  )
  if (idx === -1) throw new Error(`No route connects "${fromPin.name}" and "${toPin.name}" on "${map.name}".`)
  const [removed] = map.routes.splice(idx, 1)
  return { map, removed }
}

/** Human-readable travel duration ("30 min", "2h 30m", "2 days"). */
export function formatTravelHours(hours: number | undefined): string {
  if (hours === undefined) return ""
  const totalMin = Math.round(hours * 60)
  if (totalMin < 60) return `${totalMin} min`
  if (totalMin % (24 * 60) === 0) {
    const d = totalMin / (24 * 60)
    return `${d} ${d === 1 ? "day" : "days"}`
  }
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}
