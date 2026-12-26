/**
 * Battle-map domain types for dnd-mcp.
 *
 * Spatial model inspired by Campfire (https://github.com/AwsomeFox/campfire, MIT License),
 * adapted to grid-cell coordinates (0 <= x < widthCells, 0 <= y < heightCells) so both
 * the AI DM and the MCP App UI speak exact D&D 5e grid squares without aspect-ratio drift.
 */

export type MapKind = "dungeon" | "cave" | "wilderness"
export type MapSize = "small" | "medium" | "large"
export type MapTheme = "stone" | "cavern" | "forest" | "crypt"
export type TokenSize = "tiny" | "small" | "medium" | "large" | "huge" | "gargantuan"
export type AoeShape = "circle" | "cone" | "line" | "cube"
export type DistanceRule = "5e" | "5-10-5" | "euclidean"

export type MapObjectKind =
  | "wall"
  | "door"
  | "pillar"
  | "difficult_terrain"
  | "water"
  | "fire"
  | "trap"
  | "prop"
  | "marker"

export interface GridPosition {
  /** Top-left grid column occupied by the token (0-indexed). */
  x: number
  /** Top-left grid row occupied by the token (0-indexed). */
  y: number
}

export interface RoomRect {
  x: number
  y: number
  w: number
  h: number
}

export interface BattleMapConfig {
  kind: MapKind
  size: MapSize
  seed: string
  complexity: number
  theme: MapTheme
  widthCells: number
  heightCells: number
  /** Feet per grid square (standard D&D 5e = 5). */
  gridScale: number
  /** Room count reported by the generator (dungeon maps). */
  roomCount: number
}

export interface AoeTemplate {
  id: string
  shape: AoeShape
  label?: string
  /** Origin X in grid-cell coordinates (fractional allowed; e.g. cell center 5.5 or intersection 5). */
  x: number
  /** Origin Y in grid-cell coordinates. */
  y: number
  /** Radius (circle), length (cone/line), or side length (cube), in feet. */
  sizeFt: number
  /** Direction angle in degrees (0 = east, 90 = south, 180 = west, 270 = north). */
  angleDeg: number
  /** Line width in feet (defaults to 5 ft for line AoEs). */
  widthFt?: number
  color?: string
}

export interface MapObject {
  id: string
  kind: MapObjectKind
  label?: string
  /** Top-left grid column. */
  x: number
  /** Top-left grid row. */
  y: number
  /** Footprint width in cells (default 1). */
  widthCells: number
  /** Footprint height in cells (default 1). */
  heightCells: number
  color?: string
}

export interface FogRect {
  id: string
  /** Top-left grid column of the revealed rectangle. */
  x: number
  /** Top-left grid row of the revealed rectangle. */
  y: number
  /** Width in grid cells. */
  w: number
  /** Height in grid cells. */
  h: number
}

export interface FogState {
  enabled: boolean
  /** Explicit DM-revealed areas (reveals both terrain and tokens). */
  revealed: FogRect[]
  /** Persistent explored-terrain memory accumulated from party line of sight (shows dim shroud, hides unseen foes). */
  explored?: FogRect[]
  /** Dynamic party line-of-sight vision radius in feet (default 30 ft when fog is enabled). */
  visionRadiusFt?: number
}

export interface BattleMapState {
  config: BattleMapConfig
  aoes: AoeTemplate[]
  objects: MapObject[]
  fog: FogState
}
