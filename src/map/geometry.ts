/**
 * Battle-map token footprints, 5e distance math, AoE hit-testing, and fog visibility.
 *
 * Token footprint sizing and Separating Axis Theorem / circle-to-square AoE footprint
 * overlap ported from Campfire (https://github.com/AwsomeFox/campfire,
 * apps/web/src/features/encounters/tokenFootprint.ts and aoeHitTest.ts) under the MIT License.
 */

import type { Zone } from "../encounter.js"
import type { AoeShape, AoeTemplate, DistanceRule, FogRect, FogState, GridPosition, MapObject, TokenSize } from "./types.js"

const EPS = 1e-9

/** Visual footprint diameter in grid cells (D&D 5e space). */
export const TOKEN_FOOTPRINT_CELLS: Record<TokenSize, number> = {
  tiny: 0.5,
  small: 0.75,
  medium: 1,
  large: 2,
  huge: 3,
  gargantuan: 4,
}

/** Integer grid squares occupied on the battle map (Tiny/Small/Medium = 1x1, Large = 2x2, ...). */
export const TOKEN_OCCUPIED_SPAN: Record<TokenSize, number> = {
  tiny: 1,
  small: 1,
  medium: 1,
  large: 2,
  huge: 3,
  gargantuan: 4,
}

/** Normalize a D&D SRD sizeCategory string ("Large", "medium", etc.) to a TokenSize. */
export function normalizeTokenSize(sizeCategory?: string): TokenSize {
  const s = (sizeCategory ?? "").trim().toLowerCase()
  if (s === "tiny" || s === "small" || s === "medium" || s === "large" || s === "huge" || s === "gargantuan") {
    return s
  }
  return "medium"
}

export function tokenFootprintCells(size: TokenSize): number {
  return TOKEN_FOOTPRINT_CELLS[size] ?? 1
}

export function tokenOccupiedSpan(size: TokenSize): number {
  return TOKEN_OCCUPIED_SPAN[size] ?? 1
}

export interface Point {
  x: number
  y: number
}

/** Center of a placed token in grid-cell coordinates (e.g. Medium at (4, 7) -> (4.5, 7.5)). */
export function tokenCenter(pos: GridPosition, sizeCategory?: string): Point {
  const span = tokenOccupiedSpan(normalizeTokenSize(sizeCategory))
  return { x: pos.x + span / 2, y: pos.y + span / 2 }
}

/**
 * Grid distance in cells between two single cells `(ax, ay)` and `(bx, by)` under the chosen rule:
 * - `"5e"` (default): Chebyshev (diagonals = 1 cell / 5 ft, standard 5e grid rule)
 * - `"5-10-5"`: alternating diagonal cost (DMG optional rule)
 * - `"euclidean"`: straight-line distance
 */
export function gridDeltaCells(dx: number, dy: number, rule: DistanceRule = "5e"): number {
  const adx = Math.abs(dx)
  const ady = Math.abs(dy)
  if (rule === "euclidean") return Math.hypot(adx, ady)
  if (rule === "5-10-5") {
    const diag = Math.min(adx, ady)
    const straight = Math.max(adx, ady) - diag
    return straight + diag + Math.floor(diag / 2)
  }
  return Math.max(adx, ady)
}

/**
 * Edge-to-edge distance in feet between two placed tokens on the grid, respecting their
 * occupied square spans (e.g. a Medium token adjacent to a 2x2 Large ogre is 5 ft away).
 * Overlapping tokens report 0 ft.
 */
export function tokenDistanceFeet(
  aPos: GridPosition,
  aSize: string | undefined,
  bPos: GridPosition,
  bSize: string | undefined,
  gridScale = 5,
  rule: DistanceRule = "5e",
): number {
  const spanA = tokenOccupiedSpan(normalizeTokenSize(aSize))
  const spanB = tokenOccupiedSpan(normalizeTokenSize(bSize))

  // Compute minimum cell separation along each axis between [pos, pos + span - 1] intervals.
  const aMinX = aPos.x
  const aMaxX = aPos.x + spanA - 1
  const bMinX = bPos.x
  const bMaxX = bPos.x + spanB - 1
  const dx = aMaxX < bMinX ? bMinX - aMaxX : bMaxX < aMinX ? aMinX - bMaxX : 0

  const aMinY = aPos.y
  const aMaxY = aPos.y + spanA - 1
  const bMinY = bPos.y
  const bMaxY = bPos.y + spanB - 1
  const dy = aMaxY < bMinY ? bMinY - aMaxY : bMaxY < aMinY ? aMinY - bMaxY : 0

  const cells = gridDeltaCells(dx, dy, rule)
  return Math.round(cells * gridScale * 10) / 10
}

/** Distance moved in feet between two grid positions for a single token. */
export function moveDistanceFeet(
  from: GridPosition,
  to: GridPosition,
  gridScale = 5,
  rule: DistanceRule = "5e",
): number {
  const cells = gridDeltaCells(to.x - from.x, to.y - from.y, rule)
  return Math.round(cells * gridScale * 10) / 10
}

/** Derive dnd-mcp's abstract Zone ("melee" / "near" / "far") from exact distance in feet. */
export function zoneFromDistanceFeet(feet: number): Zone {
  if (feet <= 5) return "melee"
  if (feet <= 30) return "near"
  return "far"
}

// ---------- AoE geometry & footprint hit-testing (adapted from Campfire aoeHitTest.ts) ----------

/** Ray-casting point-in-polygon test (even-odd rule). */
export function pointInPolygon(px: number, py: number, vertices: readonly Point[]): boolean {
  if (vertices.length < 3) return false
  let inside = false
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const xi = vertices[i].x
    const yi = vertices[i].y
    const xj = vertices[j].x
    const yj = vertices[j].y
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

/**
 * Polygon vertices for cone, line, or cube AoE in grid-cell coordinates.
 * - `cone`: D&D 5e cone (width at distance L equals L; half-width at far edge = L/2).
 * - `line`: rectangle extending lengthCells along angleRad with width widthCells.
 * - `cube`: square of side lengthCells extending from origin along angleRad (5e point-of-origin on a face).
 */
export function aoePolygonVertices(
  shape: Exclude<AoeShape, "circle">,
  ox: number,
  oy: number,
  lengthCells: number,
  angleRad: number,
  widthCells = 1,
): Point[] {
  const dx = Math.cos(angleRad)
  const dy = Math.sin(angleRad)
  const px = -dy
  const py = dx
  const fx = ox + dx * lengthCells
  const fy = oy + dy * lengthCells

  if (shape === "cone") {
    const half = lengthCells / 2
    return [
      { x: ox, y: oy },
      { x: fx + px * half, y: fy + py * half },
      { x: fx - px * half, y: fy - py * half },
    ]
  }

  const half = shape === "cube" ? lengthCells / 2 : widthCells / 2
  return [
    { x: ox + px * half, y: oy + py * half },
    { x: fx + px * half, y: fy + py * half },
    { x: fx - px * half, y: fy - py * half },
    { x: ox - px * half, y: oy - py * half },
  ]
}

function polygonProjection(poly: readonly Point[], axis: Point): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (const v of poly) {
    const d = v.x * axis.x + v.y * axis.y
    if (d < min) min = d
    if (d > max) max = d
  }
  return { min, max }
}

function intervalsOverlap(a: { min: number; max: number }, b: { min: number; max: number }): boolean {
  return a.max > b.min + EPS && b.max > a.min + EPS
}

function normalAxis(a: Point, b: Point): Point | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (!(len > EPS)) return null
  return { x: -dy / len, y: dx / len }
}

/** Separating Axis Theorem intersection test for two convex polygons. */
function convexPolygonsIntersect(a: readonly Point[], b: readonly Point[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length
      const axis = normalAxis(poly[i], poly[j])
      if (!axis) continue
      const pa = polygonProjection(a, axis)
      const pb = polygonProjection(b, axis)
      if (!intervalsOverlap(pa, pb)) return false
    }
  }
  return true
}

/** Shortest distance from circle center `(ox, oy)` to an axis-aligned square centered at `(sx, sy)` with half-size `half`. */
function circleToSquareDistance(ox: number, oy: number, sx: number, sy: number, half: number): number {
  const dx = Math.max(0, Math.abs(ox - sx) - half)
  const dy = Math.max(0, Math.abs(oy - sy) - half)
  return Math.hypot(dx, dy)
}

function squareFootprintVertices(cx: number, cy: number, half: number): Point[] {
  return [
    { x: cx - half, y: cy - half },
    { x: cx + half, y: cy - half },
    { x: cx + half, y: cy + half },
    { x: cx - half, y: cy + half },
  ]
}

/** True when a token's actual size footprint overlaps the given AoE template. */
export function tokenInAoe(
  pos: GridPosition,
  sizeCategory: string | undefined,
  aoe: AoeTemplate,
  gridScale = 5,
): boolean {
  if (!(gridScale > 0) || !(aoe.sizeFt > 0)) return false
  const size = normalizeTokenSize(sizeCategory)
  const center = tokenCenter(pos, size)
  const half = tokenFootprintCells(size) / 2
  const lengthCells = aoe.sizeFt / gridScale

  if (aoe.shape === "circle") {
    return circleToSquareDistance(aoe.x, aoe.y, center.x, center.y, half) < lengthCells - EPS
  }

  const widthCells = (aoe.widthFt ?? gridScale) / gridScale
  const angleRad = (aoe.angleDeg * Math.PI) / 180
  const aoeVerts = aoePolygonVertices(aoe.shape, aoe.x, aoe.y, lengthCells, angleRad, widthCells)
  if (!(half > EPS)) return pointInPolygon(center.x, center.y, aoeVerts)
  const tokenSquare = squareFootprintVertices(center.x, center.y, half)
  return convexPolygonsIntersect(tokenSquare, aoeVerts)
}

/** Return every placed combatant whose footprint intersects the AoE template. */
export function combatantsInAoe<T extends { position?: GridPosition; sizeCategory?: string }>(
  combatants: readonly T[],
  aoe: AoeTemplate,
  gridScale = 5,
): T[] {
  return combatants.filter(c => c.position !== undefined && tokenInAoe(c.position, c.sizeCategory, aoe, gridScale))
}

/** True when grid cell `(x, y)` is visible under the current fog-of-war state. */
export function isCellRevealed(x: number, y: number, fog: FogState | undefined): boolean {
  if (!fog || !fog.enabled) return true
  return fog.revealed.some(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
}

/** True when grid cell `(x, y)` falls inside any rectangle in `rects`. */
export function isCellInRects(x: number, y: number, rects: readonly FogRect[] | undefined): boolean {
  if (!rects || rects.length === 0) return false
  return rects.some(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
}

/** Expand a list of FogRects into a coordinate key set `"x,y"` clamped to `[0..width-1] x [0..height-1]`. */
export function expandRectsToCellSet(rects: readonly FogRect[] | undefined, width: number, height: number): Set<string> {
  const out = new Set<string>()
  if (!rects) return out
  for (const r of rects) {
    const x0 = Math.max(0, Math.floor(r.x))
    const y0 = Math.max(0, Math.floor(r.y))
    const x1 = Math.min(width, Math.ceil(r.x + r.w))
    const y1 = Math.min(height, Math.ceil(r.y + r.h))
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) out.add(`${x},${y}`)
    }
  }
  return out
}

/**
 * Pack a boolean cell set `"x,y"` into minimal horizontal-then-vertical merged FogRects so SVG masks
 * and saved fog memory stay tiny (typically 5–25 rects instead of hundreds of 1x1 squares).
 */
export function packCellsToRects(cells: ReadonlySet<string>, width: number, height: number, idPrefix = "vis"): FogRect[] {
  const runsByRow: Array<Array<{ x: number; w: number }>> = []
  for (let y = 0; y < height; y++) {
    const rowRuns: Array<{ x: number; w: number }> = []
    let x = 0
    while (x < width) {
      if (!cells.has(`${x},${y}`)) {
        x++
        continue
      }
      const start = x
      while (x < width && cells.has(`${x},${y}`)) x++
      rowRuns.push({ x: start, w: x - start })
    }
    runsByRow.push(rowRuns)
  }

  // Merge vertically identical `(x, w)` spans across adjacent rows.
  const active = new Map<string, { x: number; y: number; w: number; h: number }>()
  const finished: Array<{ x: number; y: number; w: number; h: number }> = []
  for (let y = 0; y < height; y++) {
    const seenKeys = new Set<string>()
    for (const run of runsByRow[y]) {
      const key = `${run.x}:${run.w}`
      seenKeys.add(key)
      const prev = active.get(key)
      if (prev && prev.y + prev.h === y) {
        prev.h++
      } else {
        if (prev) finished.push(prev)
        active.set(key, { x: run.x, y, w: run.w, h: 1 })
      }
    }
    for (const [key, rect] of active) {
      if (!seenKeys.has(key)) {
        finished.push(rect)
        active.delete(key)
      }
    }
  }
  for (const rect of active.values()) finished.push(rect)
  finished.sort((a, b) => a.y - b.y || a.x - b.x)
  return finished.map((r, i) => ({ id: `${idPrefix}-${i}`, ...r }))
}

/**
 * Compute real 2D Line-of-Sight visible grid cells from one or more circular-radius party origins.
 * Blocks sight at solid map walls (`grid.cells === 0`) and blocking objects (`wall`, `door`),
 * revealing the visible wall face itself while hiding everything behind it.
 */
export function computeVisibleCells(
  grid: GridSurface,
  objects: readonly MapObject[],
  origins: ReadonlyArray<{ position: GridPosition; sizeCategory?: string; radiusCells: number }>,
): Set<string> {
  const visible = new Set<string>()
  const w = grid.w
  const h = grid.h

  // Pre-index blocking cells (map walls + placed wall/door objects) for fast O(1) ray checks.
  const blocked = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) {
    if ((grid.cells[i] ?? 0) === 0) blocked[i] = 1
  }
  for (const obj of objects) {
    if (obj.kind !== "wall" && obj.kind !== "door") continue
    const x0 = Math.max(0, Math.floor(obj.x))
    const y0 = Math.max(0, Math.floor(obj.y))
    const x1 = Math.min(w, Math.ceil(obj.x + obj.widthCells))
    const y1 = Math.min(h, Math.ceil(obj.y + obj.heightCells))
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) blocked[y * w + x] = 1
    }
  }

  for (const origin of origins) {
    const span = tokenOccupiedSpan(normalizeTokenSize(origin.sizeCategory))
    const originCells = new Set<string>()
    for (const c of occupiedCells(origin.position, origin.sizeCategory)) {
      if (c.x >= 0 && c.x < w && c.y >= 0 && c.y < h) {
        const key = `${c.x},${c.y}`
        visible.add(key)
        originCells.add(key)
      }
    }
    const radius = Math.max(1, origin.radiusCells)
    const maxDist = radius + 0.5
    const from: Point = { x: origin.position.x + span / 2, y: origin.position.y + span / 2 }
    const minX = Math.max(0, Math.floor(from.x - maxDist))
    const maxX = Math.min(w - 1, Math.ceil(from.x + maxDist))
    const minY = Math.max(0, Math.floor(from.y - maxDist))
    const maxY = Math.min(h - 1, Math.ceil(from.y + maxDist))

    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) {
        const to: Point = { x: tx + 0.5, y: ty + 0.5 }
        if (Math.hypot(to.x - from.x, to.y - from.y) > maxDist) continue
        const ray = rayGridCells(from, to)
        for (const step of ray) {
          if (step.x < 0 || step.x >= w || step.y < 0 || step.y >= h) break
          const key = `${step.x},${step.y}`
          visible.add(key)
          if (!originCells.has(key) && blocked[step.y * w + step.x] === 1) break
        }
      }
    }
  }
  return visible
}

// ---------- Tactical 5e Grid Physics: Line of Sight, Cover, Difficult Terrain, Opportunity Attacks ----------

/** All integer grid cells occupied by a token at `pos` with `sizeCategory`. */
export function occupiedCells(pos: GridPosition, sizeCategory?: string): GridPosition[] {
  const span = tokenOccupiedSpan(normalizeTokenSize(sizeCategory))
  const cells: GridPosition[] = []
  for (let dy = 0; dy < span; dy++) {
    for (let dx = 0; dx < span; dx++) {
      cells.push({ x: pos.x + dx, y: pos.y + dy })
    }
  }
  return cells
}

/**
 * Dense grid-cell ray traversal from point `from` to `to` (in grid-cell coordinates).
 * Samples at 0.1-cell steps so thin corner crossings and wall cells are never skipped.
 */
export function rayGridCells(from: Point, to: Point): GridPosition[] {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const dist = Math.hypot(dx, dy)
  if (dist < EPS) return [{ x: Math.floor(from.x), y: Math.floor(from.y) }]
  const steps = Math.max(2, Math.ceil(dist * 10))
  const out: GridPosition[] = []
  const seen = new Set<string>()
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const cx = Math.floor(from.x + dx * t)
    const cy = Math.floor(from.y + dy * t)
    const key = `${cx},${cy}`
    if (!seen.has(key)) {
      seen.add(key)
      out.push({ x: cx, y: cy })
    }
  }
  return out
}

export type CoverGrade = "none" | "half" | "three-quarters" | "total"

export interface LosCoverResult {
  blocked: boolean
  cover: CoverGrade
  reasons: string[]
}

function objectsAtCell(objects: readonly MapObject[], x: number, y: number): MapObject[] {
  return objects.filter(o => x >= o.x && x < o.x + o.widthCells && y >= o.y && y < o.y + o.heightCells)
}

export interface GridSurface {
  w: number
  h: number
  cells: readonly number[]
}

function evaluateSingleRay(
  grid: GridSurface,
  objects: readonly MapObject[],
  from: Point,
  to: Point,
  excluded: ReadonlySet<string>,
  interveningCells: ReadonlyMap<string, string>,
): LosCoverResult {
  const cells = rayGridCells(from, to)
  const width = grid.w
  const height = grid.h
  let obstacleHits = 0
  let creatureHit: string | undefined
  const reasons = new Set<string>()

  for (const c of cells) {
    const key = `${c.x},${c.y}`
    if (excluded.has(key)) continue
    if (c.y < 0 || c.y >= height || c.x < 0 || c.x >= width) {
      return { blocked: true, cover: "total", reasons: ["map boundary"] }
    }
    const cellObjs = objectsAtCell(objects, c.x, c.y)
    const blocker = cellObjs.find(o => o.kind === "wall" || o.kind === "door")
    if (blocker) {
      return { blocked: true, cover: "total", reasons: [blocker.label || blocker.kind] }
    }
    const cellVal = grid.cells[c.y * width + c.x] ?? 0
    if (cellVal === 0) {
      return { blocked: true, cover: "total", reasons: ["wall"] }
    }
    const coverObj = cellObjs.find(o => o.kind === "pillar" || o.kind === "prop")
    if (coverObj) {
      obstacleHits++
      reasons.add(coverObj.label || coverObj.kind)
    } else if (cellVal === 2) {
      obstacleHits++
      reasons.add("terrain obstacle")
    }
    const creature = interveningCells.get(key)
    if (creature) {
      creatureHit = creature
      reasons.add(`intervening ${creature}`)
    }
  }

  if (obstacleHits >= 2) {
    return { blocked: false, cover: "three-quarters", reasons: [...reasons] }
  }
  if (obstacleHits >= 1 || creatureHit) {
    return { blocked: false, cover: "half", reasons: [...reasons] }
  }
  return { blocked: false, cover: "none", reasons: [] }
}

const COVER_RANK: Record<CoverGrade, number> = { none: 0, half: 1, "three-quarters": 2, total: 3 }

/**
 * Evaluates 5e Line of Sight and Cover between two points/tokens on the battle map.
 * Checks center-to-center first; if blocked, tests DMG corner-peeking rays (slightly inset
 * from the origin square corners) so creatures standing beside a doorway or corner can shoot
 * past it with realistic cover rather than false wall-clips.
 */
export function lineOfSightAndCover(
  grid: GridSurface,
  objects: readonly MapObject[],
  from: Point,
  to: Point,
  options: {
    fromPos?: GridPosition
    fromSize?: string
    toPos?: GridPosition
    toSize?: string
    excludeCells?: readonly GridPosition[]
    interveningTokens?: ReadonlyArray<{ name: string; position: GridPosition; sizeCategory?: string }>
  } = {},
): LosCoverResult {
  const excluded = new Set<string>()
  for (const c of options.excludeCells ?? []) excluded.add(`${c.x},${c.y}`)
  if (options.fromPos) {
    for (const c of occupiedCells(options.fromPos, options.fromSize)) excluded.add(`${c.x},${c.y}`)
  }
  if (options.toPos) {
    for (const c of occupiedCells(options.toPos, options.toSize)) excluded.add(`${c.x},${c.y}`)
  }

  const interveningCells = new Map<string, string>()
  for (const tok of options.interveningTokens ?? []) {
    for (const c of occupiedCells(tok.position, tok.sizeCategory)) {
      const key = `${c.x},${c.y}`
      if (!excluded.has(key)) interveningCells.set(key, tok.name)
    }
  }

  const centerResult = evaluateSingleRay(grid, objects, from, to, excluded, interveningCells)
  if (!centerResult.blocked) return centerResult

  // 5e DMG corner-peeking: if center ray hits a wall corner, check inset corners of the origin square
  if (!options.fromPos) return centerResult
  const span = tokenOccupiedSpan(normalizeTokenSize(options.fromSize))
  const inset = 0.12
  const corners: Point[] = [
    { x: options.fromPos.x + inset, y: options.fromPos.y + inset },
    { x: options.fromPos.x + span - inset, y: options.fromPos.y + inset },
    { x: options.fromPos.x + inset, y: options.fromPos.y + span - inset },
    { x: options.fromPos.x + span - inset, y: options.fromPos.y + span - inset },
  ]
  let best: LosCoverResult = centerResult
  for (const corner of corners) {
    const res = evaluateSingleRay(grid, objects, corner, to, excluded, interveningCells)
    if (!res.blocked) {
      // Peeking around a wall corner grants the target at least Half Cover
      const upgraded: LosCoverResult =
        COVER_RANK[res.cover] < COVER_RANK.half
          ? { blocked: false, cover: "half", reasons: [...new Set([...res.reasons, "wall corner"])] }
          : res
      if (best.blocked || COVER_RANK[upgraded.cover] < COVER_RANK[best.cover]) {
        best = upgraded
      }
    }
  }
  return best
}

/**
 * Computes movement cost in feet from `from` to `to`, adding +1 cell (2x cost) for every
 * entered cell overlapping a `difficult_terrain` or `water` map object (5e Difficult Terrain rule).
 */
export function pathMovementCostFt(
  objects: readonly MapObject[],
  from: GridPosition,
  to: GridPosition,
  gridScale = 5,
  rule: DistanceRule = "5e",
): { baseFt: number; effectiveFt: number; difficultCells: number } {
  const baseFt = moveDistanceFeet(from, to, gridScale, rule)
  if (baseFt === 0) return { baseFt: 0, effectiveFt: 0, difficultCells: 0 }
  const difficultObjs = objects.filter(o => o.kind === "difficult_terrain" || o.kind === "water")
  if (difficultObjs.length === 0) return { baseFt, effectiveFt: baseFt, difficultCells: 0 }

  let cx = from.x
  let cy = from.y
  let difficultCells = 0
  const maxSteps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y))
  for (let s = 0; s < maxSteps; s++) {
    cx += Math.sign(to.x - cx)
    cy += Math.sign(to.y - cy)
    if (objectsAtCell(difficultObjs, cx, cy).length > 0) difficultCells++
  }
  const effectiveFt = Math.round((baseFt + difficultCells * gridScale) * 10) / 10
  return { baseFt, effectiveFt, difficultCells }
}

const INCAPACITATING_CONDITIONS = new Set(["incapacitated", "paralyzed", "stunned", "unconscious", "petrified"])

/**
 * Returns names of living, non-incapacitated hostile combatants with an available Reaction
 * whose 5 ft melee reach `mover` started inside and exited (5e Opportunity Attack trigger).
 */
export function opportunityAttackThreats<
  T extends {
    name: string
    team?: string
    hp: number
    isDead?: boolean
    position?: GridPosition
    sizeCategory?: string
    conditions?: readonly { name: string }[]
    turnState?: { reactionUsed?: boolean }
  },
>(
  mover: T,
  beforePos: GridPosition,
  afterPos: GridPosition,
  combatants: readonly T[],
  gridScale = 5,
): string[] {
  if (!mover.team) return []
  const moverConds = (mover.conditions ?? []).map(c => c.name.toLowerCase())
  if (moverConds.some(c => c === "disengage" || c === "disengaging")) return []

  const threats: string[] = []
  for (const other of combatants) {
    if (other.name === mover.name || !other.position) continue
    if (!other.team || other.team === mover.team) continue
    if (other.isDead || other.hp <= 0) continue
    if (other.turnState?.reactionUsed) continue
    const otherConds = (other.conditions ?? []).map(c => c.name.toLowerCase())
    if (otherConds.some(c => INCAPACITATING_CONDITIONS.has(c))) continue

    const beforeDist = tokenDistanceFeet(beforePos, mover.sizeCategory, other.position, other.sizeCategory, gridScale)
    const afterDist = tokenDistanceFeet(afterPos, mover.sizeCategory, other.position, other.sizeCategory, gridScale)
    if (beforeDist <= 5 && afterDist > 5) {
      threats.push(other.name)
    }
  }
  return threats
}
