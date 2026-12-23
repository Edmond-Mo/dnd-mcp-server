import { describe, test } from "node:test"
import assert from "node:assert/strict"
import {
  autoPlaceCombatants,
  generateBattleMap,
  getMapCell,
  renderBattleMapSvg,
} from "./mapGenerator.js"
import {
  aoePolygonVertices,
  combatantsInAoe,
  isCellRevealed,
  moveDistanceFeet,
  normalizeTokenSize,
  tokenDistanceFeet,
  tokenInAoe,
  tokenOccupiedSpan,
  zoneFromDistanceFeet,
} from "./geometry.js"
import type { AoeTemplate, FogState } from "./types.js"

describe("battle map generator (Campfire port)", () => {
  test("is deterministic: identical seed and params produce byte-identical SVG", () => {
    const a = generateBattleMap({ kind: "dungeon", size: "small", seed: "fen-crypt", complexity: 0.6, theme: "crypt" })
    const b = generateBattleMap({ kind: "dungeon", size: "small", seed: "fen-crypt", complexity: 0.6, theme: "crypt" })
    assert.equal(a.svg, b.svg)
    assert.equal(renderBattleMapSvg(a.config), a.svg)
    assert.equal(a.config.widthCells, 20)
    assert.equal(a.config.heightCells, 15)
    assert.ok(a.rooms.length >= 1)
    assert.match(a.svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
    assert.doesNotMatch(a.svg, /<script/i)
  })

  test("generates all three map kinds (dungeon, cave, wilderness) and sizes", () => {
    const cave = generateBattleMap({ kind: "cave", size: "medium", seed: "grotto" })
    assert.equal(cave.config.widthCells, 30)
    assert.equal(cave.config.heightCells, 22)
    assert.equal(cave.config.theme, "cavern")

    const wild = generateBattleMap({ kind: "wilderness", size: "large", seed: "clearing" })
    assert.equal(wild.config.widthCells, 40)
    assert.equal(wild.config.heightCells, 30)
    assert.equal(wild.config.theme, "forest")
    assert.ok(wild.grid.cells.some(c => c === 1))
    assert.ok(wild.grid.cells.some(c => c === 2))
  })

  test("generated caves always have a single 4-connected walkable floor component", () => {
    for (let i = 0; i < 15; i++) {
      const cave = generateBattleMap({ kind: "cave", size: "small", seed: `cave-conn-${i}`, complexity: (i % 5) * 0.2 })
      const { w, h, cells } = cave.grid
      const floorCount = cells.filter(c => c === 1).length
      assert.ok(floorCount >= 4, `cave-conn-${i} had too few floor cells: ${floorCount}`)
      const start = cells.indexOf(1)
      const visited = new Set<number>([start])
      const queue = [start]
      for (let head = 0; head < queue.length; head++) {
        const cur = queue[head]
        const cx = cur % w
        const cy = (cur - cx) / w
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = cx + dx
          const ny = cy + dy
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
          const ni = ny * w + nx
          if (cells[ni] === 1 && !visited.has(ni)) {
            visited.add(ni)
            queue.push(ni)
          }
        }
      }
      assert.equal(visited.size, floorCount, `cave-conn-${i} had disconnected floor pockets`)
    }
  })

  test("autoPlaceCombatants places party and enemies on walkable, non-overlapping cells", () => {
    const map = generateBattleMap({ kind: "dungeon", size: "medium", seed: "ambush-1" })
    const candidates = [
      { name: "Hero 1", isParty: true, sizeCategory: "Medium" },
      { name: "Hero 2", isParty: true, sizeCategory: "Small" },
      { name: "Ogre", isParty: false, sizeCategory: "Large" },
      { name: "Goblin 1", isParty: false, sizeCategory: "Small" },
      { name: "Goblin 2", isParty: false, sizeCategory: "Small" },
    ]
    const placements = autoPlaceCombatants(map.grid, map.rooms, candidates)
    assert.equal(placements.size, candidates.length)

    const occupied = new Set<string>()
    for (const c of candidates) {
      const pos = placements.get(c.name)!
      const span = tokenOccupiedSpan(normalizeTokenSize(c.sizeCategory))
      for (let dy = 0; dy < span; dy++) {
        for (let dx = 0; dx < span; dx++) {
          const key = `${pos.x + dx},${pos.y + dy}`
          assert.ok(!occupied.has(key), `overlap at ${key}`)
          occupied.add(key)
          assert.notEqual(getMapCell(map.grid, pos.x + dx, pos.y + dy), 0, `${c.name} placed on wall`)
        }
      }
    }
  })

  test("autoPlaceCombatants picks a tactical room pair rather than distant opposite-corner rooms", () => {
    const w = 40
    const h = 30
    const cells = new Array<0 | 1 | 2>(w * h).fill(1)
    const grid = { w, h, cells }
    const rooms = [
      { x: 2, y: 2, w: 5, h: 5 },   // center (4, 4)
      { x: 32, y: 22, w: 5, h: 5 }, // center (34, 24) -> ~36 cells from room 0
      { x: 12, y: 2, w: 5, h: 5 },  // center (14, 4)  -> 10 cells from room 0 (ideal!)
    ]
    const placements = autoPlaceCombatants(grid, rooms, [
      { name: "Hero", isParty: true },
      { name: "Goblin", isParty: false },
    ])
    const hero = placements.get("Hero")!
    const gob = placements.get("Goblin")!
    const dist = Math.hypot(gob.x - hero.x, gob.y - hero.y)
    assert.ok(dist >= 5 && dist <= 15, `expected tactical room separation (~10 cells), got ${dist}`)
  })
})

describe("battle map geometry, distances & AoE hit-testing", () => {
  test("edge-to-edge tokenDistanceFeet respects Large footprints and 5e Chebyshev diagonals", () => {
    // Adjacent Medium tokens -> 5 ft
    assert.equal(tokenDistanceFeet({ x: 4, y: 4 }, "Medium", { x: 5, y: 5 }, "Medium"), 5)
    // Medium at (3, 4) next to Large 2x2 at (4, 4) -> adjacent -> 5 ft
    assert.equal(tokenDistanceFeet({ x: 3, y: 4 }, "Medium", { x: 4, y: 4 }, "Large"), 5)
    // Medium at (6, 5) next to Large 2x2 occupying (4..5, 4..5) -> adjacent -> 5 ft
    assert.equal(tokenDistanceFeet({ x: 6, y: 5 }, "Medium", { x: 4, y: 4 }, "Large"), 5)
    // Medium 3 squares away -> 15 ft
    assert.equal(tokenDistanceFeet({ x: 1, y: 1 }, "Medium", { x: 4, y: 2 }, "Medium"), 15)
    // Overlapping -> 0 ft
    assert.equal(tokenDistanceFeet({ x: 4, y: 4 }, "Medium", { x: 4, y: 4 }, "Large"), 0)

    assert.equal(moveDistanceFeet({ x: 2, y: 2 }, { x: 6, y: 4 }), 20)
    assert.equal(zoneFromDistanceFeet(5), "melee")
    assert.equal(zoneFromDistanceFeet(25), "near")
    assert.equal(zoneFromDistanceFeet(45), "far")
  })

  test("circle AoE (Fireball) hits Medium and edge-overlapping Large tokens", () => {
    const fireball: AoeTemplate = {
      id: "aoe-1",
      shape: "circle",
      label: "Fireball",
      x: 10,
      y: 10,
      sizeFt: 20, // 4-cell radius
      angleDeg: 0,
    }
    const roster = [
      { name: "Inside", position: { x: 11, y: 10 }, sizeCategory: "Medium" },
      { name: "EdgeLarge", position: { x: 13, y: 9 }, sizeCategory: "Large" }, // occupies 13..15, center 14,10 -> left edge 13 -> dist 3 < 4
      { name: "FarAway", position: { x: 18, y: 18 }, sizeCategory: "Medium" },
      { name: "Unplaced", sizeCategory: "Medium" },
    ]
    const hits = combatantsInAoe(roster, fireball, 5).map(c => c.name)
    assert.deepEqual(hits, ["Inside", "EdgeLarge"])
  })

  test("cone, line, and cube AoEs test oriented polygons accurately", () => {
    // 15 ft cone pointing east from (5, 5)
    const cone: AoeTemplate = { id: "c1", shape: "cone", x: 5, y: 5, sizeFt: 15, angleDeg: 0 }
    assert.equal(aoePolygonVertices("cone", 5, 5, 3, 0, 1).length, 3)
    assert.equal(tokenInAoe({ x: 6, y: 5 }, "Medium", cone, 5), true)
    assert.equal(tokenInAoe({ x: 2, y: 5 }, "Medium", cone, 5), false) // behind origin

    // 30 ft lightning line pointing south (90 deg) from (8.5, 2)
    const line: AoeTemplate = { id: "l1", shape: "line", x: 8.5, y: 2, sizeFt: 30, angleDeg: 90, widthFt: 5 }
    assert.equal(tokenInAoe({ x: 8, y: 5 }, "Medium", line, 5), true)
    assert.equal(tokenInAoe({ x: 10, y: 5 }, "Medium", line, 5), false)

    // 15 ft cube pointing east from (4, 6.5)
    const cube: AoeTemplate = { id: "q1", shape: "cube", x: 4, y: 6.5, sizeFt: 15, angleDeg: 0 }
    assert.equal(tokenInAoe({ x: 5, y: 6 }, "Medium", cube, 5), true)
    assert.equal(tokenInAoe({ x: 2, y: 6 }, "Medium", cube, 5), false)
  })

  test("fog visibility allows all cells when disabled and restricts to revealed rects when enabled", () => {
    const disabled: FogState = { enabled: false, revealed: [] }
    assert.equal(isCellRevealed(0, 0, disabled), true)

    const enabled: FogState = {
      enabled: true,
      revealed: [{ id: "f1", x: 3, y: 4, w: 5, h: 4 }],
    }
    assert.equal(isCellRevealed(3, 4, enabled), true)
    assert.equal(isCellRevealed(7, 7, enabled), true)
    assert.equal(isCellRevealed(8, 7, enabled), false)
    assert.equal(isCellRevealed(2, 4, enabled), false)
  })
})
