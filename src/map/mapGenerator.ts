/**
 * Deterministic procedural SVG battle-map generator + collision-free token auto-placement.
 *
 * Procedural dungeon/cave/wilderness generator and SVG renderer ported from
 * Campfire (https://github.com/AwsomeFox/campfire, apps/server/src/modules/maps/map-generator.ts)
 * under the MIT License.
 *
 * Pure and deterministic: identical input (kind, size, complexity, theme, seed) always
 * produces byte-identical SVG and grid data, so Encounter snapshots only need to store
 * the compact BattleMapConfig rather than raw SVG XML.
 */

import { normalizeTokenSize, tokenOccupiedSpan } from "./geometry.js"
import type { BattleMapConfig, GridPosition, MapKind, MapSize, MapTheme, RoomRect } from "./types.js"

/** One grid cell's edge length in SVG user units. */
export const MAP_CELL_PX = 40

/** Bounded cell dimensions per size preset. */
export const MAP_SIZE_DIMS: Record<MapSize, { w: number; h: number }> = {
  small: { w: 20, h: 15 },
  medium: { w: 30, h: 22 },
  large: { w: 40, h: 30 },
}

export interface MapPalette {
  bg: string // wall / rock negative space
  floor: string // walkable floor
  floorAlt: string // subtle per-room shading
  wallLine: string // floor-wall edge stroke
  grid: string // grid overlay lines
  feature: string // blocking terrain blobs / rubble
}

export const MAP_THEMES: Record<MapTheme, MapPalette> = {
  stone: { bg: "#2b2b33", floor: "#c9c2b4", floorAlt: "#bcb4a4", wallLine: "#3a3a44", grid: "#00000022", feature: "#8a8172" },
  cavern: { bg: "#221c1a", floor: "#5c6b70", floorAlt: "#52605f", wallLine: "#171210", grid: "#00000030", feature: "#3f4a4c" },
  forest: { bg: "#243024", floor: "#7d8c5a", floorAlt: "#71804f", wallLine: "#1b241b", grid: "#00000022", feature: "#3f5a2f" },
  crypt: { bg: "#1c1b22", floor: "#8a8798", floorAlt: "#7d7a8b", wallLine: "#0f0e13", grid: "#00000033", feature: "#54506a" },
}

export const DEFAULT_THEME_BY_KIND: Record<MapKind, MapTheme> = {
  dungeon: "stone",
  cave: "cavern",
  wilderness: "forest",
}

// ---------- deterministic RNG ----------

/** FNV-1a 32-bit hash of a string -> numeric seed for mulberry32. */
function hashSeed(seed: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** mulberry32 seeded PRNG. */
function mulberry32(seedNum: number): () => number {
  let a = seedNum >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

class Rng {
  private next: () => number
  constructor(seed: string) {
    this.next = mulberry32(hashSeed(seed))
  }
  float(): number {
    return this.next()
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1))
  }
  chance(p: number): boolean {
    return this.next() < p
  }
}

// ---------- grid model ----------

/** 0 = wall/rock, 1 = walkable floor, 2 = feature (blocking terrain on floor). */
export type MapCell = 0 | 1 | 2

export interface MapGrid {
  w: number
  h: number
  cells: MapCell[]
}

function makeGrid(w: number, h: number, fill: MapCell): MapGrid {
  return { w, h, cells: new Array<MapCell>(w * h).fill(fill) }
}

function idx(g: MapGrid, x: number, y: number): number {
  return y * g.w + x
}

export function getMapCell(g: MapGrid, x: number, y: number): MapCell {
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return 0
  return g.cells[idx(g, x, y)]
}

function setCell(g: MapGrid, x: number, y: number, v: MapCell): void {
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return
  g.cells[idx(g, x, y)] = v
}

// ---------- generators ----------

interface GenResult {
  grid: MapGrid
  rooms: RoomRect[]
}

function carveH(g: MapGrid, x0: number, x1: number, y: number): void {
  for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
    if (getMapCell(g, x, y) === 0) setCell(g, x, y, 1)
  }
}

function carveV(g: MapGrid, y0: number, y1: number, x: number): void {
  for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
    if (getMapCell(g, x, y) === 0) setCell(g, x, y, 1)
  }
}

/** Classic room-and-corridor dungeon. Non-overlapping rooms, L-corridors. */
function genDungeon(rng: Rng, w: number, h: number, complexity: number): GenResult {
  const g = makeGrid(w, h, 0)
  const rooms: RoomRect[] = []

  const area = w * h
  const targetRooms = Math.max(3, Math.round((area / 90) * (0.6 + complexity * 0.9)))
  const attempts = targetRooms * 6

  for (let i = 0; i < attempts && rooms.length < targetRooms; i++) {
    const rw = rng.int(3, Math.max(3, Math.min(8, Math.floor(w / 4))))
    const rh = rng.int(3, Math.max(3, Math.min(7, Math.floor(h / 4))))
    const rx = rng.int(1, w - rw - 1)
    const ry = rng.int(1, h - rh - 1)
    const candidate: RoomRect = { x: rx, y: ry, w: rw, h: rh }
    const overlaps = rooms.some(
      r => rx <= r.x + r.w && rx + rw >= r.x - 1 && ry <= r.y + r.h && ry + rh >= r.y - 1,
    )
    if (overlaps) continue
    rooms.push(candidate)
    for (let y = ry; y < ry + rh; y++) {
      for (let x = rx; x < rx + rw; x++) setCell(g, x, y, 1)
    }
  }

  // Fallback room if random placement somehow failed on a tiny grid.
  if (rooms.length === 0) {
    const fallback: RoomRect = { x: 2, y: 2, w: Math.max(3, w - 4), h: Math.max(3, h - 4) }
    rooms.push(fallback)
    for (let y = fallback.y; y < fallback.y + fallback.h; y++) {
      for (let x = fallback.x; x < fallback.x + fallback.w; x++) setCell(g, x, y, 1)
    }
  }

  const centre = (r: RoomRect) => ({ cx: Math.floor(r.x + r.w / 2), cy: Math.floor(r.y + r.h / 2) })
  for (let i = 1; i < rooms.length; i++) {
    const a = centre(rooms[i - 1])
    const b = centre(rooms[i])
    if (rng.chance(0.5)) {
      carveH(g, a.cx, b.cx, a.cy)
      carveV(g, a.cy, b.cy, b.cx)
    } else {
      carveV(g, a.cy, b.cy, a.cx)
      carveH(g, a.cx, b.cx, b.cy)
    }
  }
  return { grid: g, rooms }
}

/** One cellular-automata smoothing pass: a cell becomes wall if >=5 of its 8 neighbours are walls. */
function caStep(g: MapGrid): MapGrid {
  const next = makeGrid(g.w, g.h, 0)
  for (let y = 0; y < g.h; y++) {
    for (let x = 0; x < g.w; x++) {
      let walls = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue
          if (getMapCell(g, x + dx, y + dy) === 0) walls++
        }
      }
      const border = x === 0 || y === 0 || x === g.w - 1 || y === g.h - 1
      setCell(next, x, y, border || walls >= 5 ? 0 : 1)
    }
  }
  return next
}

/** Keep only the largest 4-connected walkable floor component so cave spawns are never isolated in disconnected pockets. */
function keepLargestFloorComponent(g: MapGrid): MapGrid {
  const visited = new Uint8Array(g.w * g.h)
  let best: number[] = []

  for (let y = 1; y < g.h - 1; y++) {
    for (let x = 1; x < g.w - 1; x++) {
      const start = idx(g, x, y)
      if (g.cells[start] !== 1 || visited[start]) continue
      const comp: number[] = [start]
      visited[start] = 1
      for (let head = 0; head < comp.length; head++) {
        const cur = comp[head]
        const cx = cur % g.w
        const cy = (cur - cx) / g.w
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx
          const ny = cy + dy
          if (nx <= 0 || ny <= 0 || nx >= g.w - 1 || ny >= g.h - 1) continue
          const ni = idx(g, nx, ny)
          if (g.cells[ni] === 1 && !visited[ni]) {
            visited[ni] = 1
            comp.push(ni)
          }
        }
      }
      if (comp.length > best.length) best = comp
    }
  }

  const next = makeGrid(g.w, g.h, 0)
  if (best.length >= 4) {
    for (const cellIdx of best) next.cells[cellIdx] = 1
  } else {
    // Fallback clearing if random noise collapsed almost entirely to rock.
    const cx = Math.floor(g.w / 2)
    const cy = Math.floor(g.h / 2)
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) setCell(next, cx + dx, cy + dy, 1)
    }
  }
  return next
}

/** Organic cavern via cellular-automata smoothing of random noise (single connected cavern). */
function genCave(rng: Rng, w: number, h: number, complexity: number): GenResult {
  let g = makeGrid(w, h, 0)
  const wallProb = 0.5 - complexity * 0.12
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1
      setCell(g, x, y, border || rng.chance(wallProb) ? 0 : 1)
    }
  }
  for (let step = 0; step < 5; step++) g = caStep(g)
  g = keepLargestFloorComponent(g)
  return { grid: g, rooms: [] }
}

/** Open ground scattered with blocking terrain blobs (rocks/thickets). */
function genWilderness(rng: Rng, w: number, h: number, complexity: number): GenResult {
  const g = makeGrid(w, h, 1)
  const blobs = Math.round((w * h) / 40) + Math.round(complexity * 12)
  for (let i = 0; i < blobs; i++) {
    const bx = rng.int(1, w - 2)
    const by = rng.int(1, h - 2)
    const r = rng.int(1, 3)
    for (let y = by - r; y <= by + r; y++) {
      for (let x = bx - r; x <= bx + r; x++) {
        const dist = Math.abs(x - bx) + Math.abs(y - by)
        if (dist <= r && rng.chance(0.7)) setCell(g, x, y, 2)
      }
    }
  }
  return { grid: g, rooms: [] }
}

// ---------- SVG rendering ----------

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

/**
 * Render a grid to a self-contained SVG string (no scripts or external references).
 * Floor cells are merged into per-row horizontal runs to keep byte size compact.
 */
function renderSvg(g: MapGrid, palette: MapPalette, seed: string, roomsShaded: RoomRect[]): string {
  const W = g.w * MAP_CELL_PX
  const H = g.h * MAP_CELL_PX
  const parts: string[] = []
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" shape-rendering="crispEdges">`,
  )
  parts.push(`<!-- battle map seed=${esc(seed)} (generator adapted from Campfire, MIT) -->`)
  parts.push(
    `<defs><pattern id="map-grid" width="${MAP_CELL_PX}" height="${MAP_CELL_PX}" patternUnits="userSpaceOnUse">` +
      `<path d="M ${MAP_CELL_PX} 0 L 0 0 0 ${MAP_CELL_PX}" fill="none" stroke="${palette.grid}" stroke-width="1"/></pattern></defs>`,
  )
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${palette.bg}"/>`)

  // Floor as merged horizontal runs.
  for (let y = 0; y < g.h; y++) {
    let runStart = -1
    for (let x = 0; x <= g.w; x++) {
      const isFloor = x < g.w && getMapCell(g, x, y) !== 0
      if (isFloor && runStart === -1) runStart = x
      if (!isFloor && runStart !== -1) {
        parts.push(
          `<rect x="${runStart * MAP_CELL_PX}" y="${y * MAP_CELL_PX}" width="${(x - runStart) * MAP_CELL_PX}" height="${MAP_CELL_PX}" fill="${palette.floor}"/>`,
        )
        runStart = -1
      }
    }
  }

  // Subtle room shading for dungeons (layered atop corridors so rooms stand out cleanly).
  for (const r of roomsShaded) {
    parts.push(
      `<rect x="${r.x * MAP_CELL_PX}" y="${r.y * MAP_CELL_PX}" width="${r.w * MAP_CELL_PX}" height="${r.h * MAP_CELL_PX}" fill="${palette.floorAlt}" fill-opacity="0.45"/>`,
    )
  }

  // Feature cells (blocking terrain) drawn as filled circles atop the floor.
  for (let y = 0; y < g.h; y++) {
    for (let x = 0; x < g.w; x++) {
      if (getMapCell(g, x, y) === 2) {
        parts.push(
          `<circle cx="${x * MAP_CELL_PX + MAP_CELL_PX / 2}" cy="${y * MAP_CELL_PX + MAP_CELL_PX / 2}" r="${MAP_CELL_PX * 0.38}" fill="${palette.feature}"/>`,
        )
      }
    }
  }

  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="url(#map-grid)"/>`)
  parts.push("</svg>")
  return parts.join("")
}

export interface GenerateMapInput {
  kind?: MapKind
  size?: MapSize
  seed?: string
  complexity?: number
  theme?: MapTheme
  gridScale?: number
}

export interface GeneratedMapResult {
  config: BattleMapConfig
  grid: MapGrid
  rooms: RoomRect[]
  svg: string
}

/** Deterministically generate a battle map grid + SVG from the given options. */
export function generateBattleMap(input: GenerateMapInput = {}): GeneratedMapResult {
  const kind: MapKind = input.kind ?? "dungeon"
  const size: MapSize = input.size ?? "small"
  const complexity = Math.max(0, Math.min(1, input.complexity ?? 0.5))
  const seed = (input.seed && input.seed.trim()) || "encounter"
  const theme: MapTheme = input.theme ?? DEFAULT_THEME_BY_KIND[kind]
  const gridScale = input.gridScale ?? 5
  const { w, h } = MAP_SIZE_DIMS[size]

  const rng = new Rng(`${kind}:${size}:${complexity}:${seed}`)
  let result: GenResult
  switch (kind) {
    case "cave":
      result = genCave(rng, w, h, complexity)
      break
    case "wilderness":
      result = genWilderness(rng, w, h, complexity)
      break
    case "dungeon":
    default:
      result = genDungeon(rng, w, h, complexity)
      break
  }

  const palette = MAP_THEMES[theme]
  const svg = renderSvg(result.grid, palette, seed, kind === "dungeon" ? result.rooms : [])
  const config: BattleMapConfig = {
    kind,
    size,
    seed,
    complexity,
    theme,
    widthCells: w,
    heightCells: h,
    gridScale,
    roomCount: result.rooms.length,
  }

  return { config, grid: result.grid, rooms: result.rooms, svg }
}

/** Re-render the deterministic SVG from a saved BattleMapConfig. */
export function renderBattleMapSvg(config: BattleMapConfig): string {
  return generateBattleMap(config).svg
}

// ---------- collision-free tactical auto-placement ----------

export interface AutoPlaceCandidate {
  name: string
  isParty: boolean
  sizeCategory?: string
}

function canPlaceSpan(
  grid: MapGrid,
  occupied: Set<string>,
  x: number,
  y: number,
  span: number,
  allowFeatures: boolean,
): boolean {
  if (x < 0 || y < 0 || x + span > grid.w || y + span > grid.h) return false
  for (let dy = 0; dy < span; dy++) {
    for (let dx = 0; dx < span; dx++) {
      const cell = getMapCell(grid, x + dx, y + dy)
      if (cell === 0) return false
      if (!allowFeatures && cell === 2) return false
      if (occupied.has(`${x + dx},${y + dy}`)) return false
    }
  }
  return true
}

function markOccupied(occupied: Set<string>, x: number, y: number, span: number): void {
  for (let dy = 0; dy < span; dy++) {
    for (let dx = 0; dx < span; dx++) {
      occupied.add(`${x + dx},${y + dy}`)
    }
  }
}

/**
 * Find the nearest valid collision-free grid cell for a token of size `span` around `(anchorX, anchorY)`.
 * Falls back to allowing feature cells or any walkable cell if the immediate area is tight.
 */
function findNearestPlacement(
  grid: MapGrid,
  occupied: Set<string>,
  anchorX: number,
  anchorY: number,
  span: number,
): GridPosition {
  const maxR = Math.max(grid.w, grid.h)
  for (const allowFeatures of [false, true]) {
    for (let r = 0; r <= maxR; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue
          const cx = anchorX + dx
          const cy = anchorY + dy
          if (canPlaceSpan(grid, occupied, cx, cy, span, allowFeatures)) {
            return { x: cx, y: cy }
          }
        }
      }
    }
  }
  // Ultimate fallback: clamp anchor inside map bounds so placement never fails.
  return {
    x: Math.max(0, Math.min(grid.w - span, anchorX)),
    y: Math.max(0, Math.min(grid.h - span, anchorY)),
  }
}

/**
 * Place party and enemy combatants in distinct, walkable, collision-free formations.
 * Dungeons pick two different rooms (closest pair at comfortable tactical distance, else
 * rooms 0 and 1); caves and wilderness anchor on opposing walkable quadrants.
 */
export function autoPlaceCombatants(
  grid: MapGrid,
  rooms: RoomRect[],
  candidates: readonly AutoPlaceCandidate[],
): Map<string, GridPosition> {
  const placements = new Map<string, GridPosition>()
  if (candidates.length === 0) return placements

  let partyAnchor = { x: Math.floor(grid.w * 0.25), y: Math.floor(grid.h * 0.5) }
  let enemyAnchor = { x: Math.floor(grid.w * 0.72), y: Math.floor(grid.h * 0.5) }

  if (rooms.length >= 2) {
    // Pick a distinct room pair closest to an ideal tactical engagement distance (~10 cells = 50 ft),
    // preferring rooms within 5-16 cells rather than random opposite corners on medium/large dungeons.
    const IDEAL_DIST = 10
    const center = (r: RoomRect) => ({ x: Math.floor(r.x + r.w / 2), y: Math.floor(r.y + r.h / 2) })
    let bestPair: [RoomRect, RoomRect] = [rooms[0], rooms[1]]
    let bestScore = Infinity
    for (let i = 0; i < rooms.length; i++) {
      const ca = center(rooms[i])
      for (let j = i + 1; j < rooms.length; j++) {
        const cb = center(rooms[j])
        const dist = Math.hypot(cb.x - ca.x, cb.y - ca.y)
        const penalty = dist < 5 || dist > 16 ? 100 : 0
        const score = penalty + Math.abs(dist - IDEAL_DIST)
        if (score < bestScore) {
          bestScore = score
          bestPair = [rooms[i], rooms[j]]
        }
      }
    }
    partyAnchor = center(bestPair[0])
    enemyAnchor = center(bestPair[1])
  } else if (rooms.length === 1) {
    const r0 = rooms[0]
    partyAnchor = { x: r0.x + 1, y: Math.floor(r0.y + r0.h / 2) }
    enemyAnchor = { x: Math.max(r0.x + 1, r0.x + r0.w - 2), y: Math.floor(r0.y + r0.h / 2) }
  } else {
    // Cave / wilderness: collect walkable floor cells and pick west-ish vs east-ish clusters.
    const floor: GridPosition[] = []
    for (let y = 1; y < grid.h - 1; y++) {
      for (let x = 1; x < grid.w - 1; x++) {
        if (getMapCell(grid, x, y) === 1) floor.push({ x, y })
      }
    }
    if (floor.length >= 2) {
      floor.sort((a, b) => a.x - b.x || a.y - b.y)
      partyAnchor = floor[Math.floor(floor.length * 0.18)]
      enemyAnchor = floor[Math.floor(floor.length * 0.82)]
    }
  }

  const occupied = new Set<string>()
  const party = candidates.filter(c => c.isParty)
  const others = candidates.filter(c => !c.isParty)

  for (const c of party) {
    const span = tokenOccupiedSpan(normalizeTokenSize(c.sizeCategory))
    const pos = findNearestPlacement(grid, occupied, partyAnchor.x, partyAnchor.y, span)
    markOccupied(occupied, pos.x, pos.y, span)
    placements.set(c.name, pos)
  }

  for (const c of others) {
    const span = tokenOccupiedSpan(normalizeTokenSize(c.sizeCategory))
    const pos = findNearestPlacement(grid, occupied, enemyAnchor.x, enemyAnchor.y, span)
    markOccupied(occupied, pos.x, pos.y, span)
    placements.set(c.name, pos)
  }

  return placements
}
