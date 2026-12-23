/**
 * Battle-map token footprints, 5e distance math, AoE hit-testing, and fog visibility.
 *
 * Token footprint sizing and Separating Axis Theorem / circle-to-square AoE footprint
 * overlap ported from Campfire (https://github.com/AwsomeFox/campfire,
 * apps/web/src/features/encounters/tokenFootprint.ts and aoeHitTest.ts) under the MIT License.
 */

import type { Zone } from "../encounter.js"
import type { AoeShape, AoeTemplate, DistanceRule, FogState, GridPosition, TokenSize } from "./types.js"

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
