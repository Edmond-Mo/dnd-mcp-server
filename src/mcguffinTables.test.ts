import { describe, test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { CAMPAIGN_TONES } from "./campaignTone.js"
import { parseNotation } from "./dice.js"
import { SKILL_NAMES, spellsOfLevel2024 } from "./srd2024.js"
import { generateMcGuffin, mcguffinArc } from "./mcguffin.js"

/** Content lint for lore/mcguffin-tables.json (the MacGuffin generator's tables; see reports/MacGuffin generator plan.md). */
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/mcguffin-tables.json")
const raw = fs.readFileSync(file, "utf-8")
const t = JSON.parse(raw)

const STRENGTHS = ["minor", "major", "legendary", "mythic"] as const
const spellLevel = new Map<string, number>()
for (let level = 0; level <= 9; level++) for (const name of spellsOfLevel2024(level)) spellLevel.set(name, level)

const unique = (names: string[], label: string) => assert.equal(new Set(names).size, names.length, `${label} has duplicate entries`)

describe("mcguffin tables", () => {
  test("each table has its expected size", () => {
    const sizes: Record<string, number> = {
      forms: 100, purposes: 80, seekers: 50, curses: 50, twists: 60, powerDomains: 30, places: 80, distortions: 24, complications: 40, endings: 60, clueVehicles: 30, endingRequirements: 40, limits: 16, truthValues: 6, facets: 6,
    }
    for (const [key, size] of Object.entries(sizes)) assert.equal(t[key].length, size, `${key} should have ${size} rows`)
  })

  test("names are unique within each table", () => {
    unique(t.forms.map((f: { form: string }) => f.form), "forms")
    unique(t.purposes.map((p: { name: string }) => p.name), "purposes")
    unique(t.seekers.map((s: { name: string }) => s.name), "seekers")
    unique(t.curses.map((c: { name: string }) => c.name), "curses")
    unique(t.twists.map((w: { name: string }) => w.name), "twists")
    unique(t.powerDomains.map((d: { domain: string }) => d.domain), "powerDomains")
    unique(t.distortions.map((d: { name: string }) => d.name), "distortions")
    unique([...t.places.map((p: { place: string }) => p.place), ...t.complications, ...t.endings, ...t.endingRequirements, ...t.clueVehicles, ...t.limits], "text rows")
  })

  test("every tag uses the shared vocabulary", () => {
    const moods = new Set(t.moods)
    for (const row of [...t.forms, ...t.seekers, ...t.twists, ...t.powerDomains]) assert.ok(moods.has(row.mood), `unknown mood "${row.mood}"`)
    assert.deepEqual(Object.keys(t.moodsByTone).sort(), [...CAMPAIGN_TONES].sort(), "moodsByTone covers every campaign tone")
    for (const [tone, list] of Object.entries(t.moodsByTone as Record<string, string[]>)) {
      assert.ok(list.length >= 2 && list.every(m => moods.has(m)), `${tone} needs two or more known moods`)
    }
    for (const row of [...t.purposes, ...t.places]) assert.ok(t.scales.includes(row.scale), `unknown scale "${row.scale}"`)
    for (const s of t.seekers) assert.ok(t.seekerGoals.includes(s.goal), `${s.name}: unknown goal "${s.goal}"`)
    for (const c of t.curses) {
      assert.ok(["mechanical", "story", "pull"].includes(c.kind), `${c.name}: kind`)
      assert.ok(["minor", "major"].includes(c.severity), `${c.name}: severity`)
    }
  })

  test("every campaign tone can still fill each mood-tagged table", () => {
    for (const [tone, list] of Object.entries(t.moodsByTone as Record<string, string[]>)) {
      for (const key of ["forms", "seekers", "twists", "powerDomains"]) {
        const fits = t[key].filter((row: { mood: string }) => list.includes(row.mood)).length
        assert.ok(fits >= 4, `${tone} leaves only ${fits} ${key}`)
      }
    }
  })

  test("every tier has purposes it may roll, and the biggest stakes wait for high tiers", () => {
    for (const p of t.purposes) assert.ok(Number.isInteger(p.minTier) && p.minTier >= 1 && p.minTier <= 4, `${p.name}: minTier`)
    for (let tier = 1; tier <= 4; tier++) {
      assert.ok(t.purposes.filter((p: { minTier: number }) => p.minTier <= tier).length >= 6, `tier ${tier} has too few purposes`)
    }
    for (const p of t.purposes.filter((p: { scale: string }) => p.scale === "planar" || p.scale === "world")) {
      assert.ok(p.minTier >= 2, `${p.name} is ${p.scale}-scale but rolls at tier 1`)
    }
  })

  test("each power strength is a real 2024 SRD spell or a written power, and spells never weaken with strength", () => {
    for (const d of t.powerDomains) {
      let previous = -1
      for (const strength of STRENGTHS) {
        const cell = d[strength]
        assert.ok(cell && (typeof cell.spell === "string") !== (typeof cell.text === "string"), `${d.domain} ${strength}: needs exactly one of spell or text`)
        if (cell.spell === undefined) continue
        const level = spellLevel.get(cell.spell)
        assert.ok(level !== undefined, `${d.domain} ${strength}: "${cell.spell}" is not a 2024 SRD spell`)
        assert.ok(level! >= previous, `${d.domain}: ${strength} ${cell.spell} is a lower level than the strength below it`)
        previous = level!
      }
    }
  })

  test("dice, DCs and facets are playable", () => {
    for (const notation of [t.artifactChance, t.seekerCount, t.legendCount]) assert.doesNotThrow(() => parseNotation(notation), notation)
    assert.ok(t.artifactOn >= 1 && t.artifactOn <= parseNotation(t.artifactChance).sides)
    assert.ok(t.sentienceChance > 0 && t.sentienceChance < 1)
    const increasing = (xs: number[]) => xs.length === 4 && xs.every((x, i) => i === 0 || x > xs[i - 1])
    assert.ok(increasing(t.curseDCByTier), "curse DCs rise by tier")
    for (const f of t.facets) {
      assert.ok(increasing(f.dcByTier), `${f.facet}: DCs rise by tier`)
      for (const skill of f.skills) assert.ok(SKILL_NAMES.includes(skill), `${f.facet}: unknown skill "${skill}"`)
    }
    assert.deepEqual(t.facets.map((f: { facet: string }) => f.facet), ["legend", "cost", "power", "purpose", "twist", "ending"], "facets are revealed in this order")
  })

  test("every limit has a brake group, and each brake group has rows", () => {
    assert.equal(t.limitGroups.length, t.limits.length)
    for (const group of t.limitGroups) assert.ok(t.brakeGroups.includes(group), `unknown group "${group}"`)
    for (const group of t.brakeGroups) assert.ok(t.brakes[group]?.length >= 8, `${group} needs 8+ brakes`)
    for (const group of new Set(t.limitGroups as string[])) {
      assert.ok(t.brakeGroups.some((g: string) => g !== group), "some brake group differs from every limit group")
    }
  })

  test("no row leans on a seeker clock: the quest's escalation stages are the only clock", () => {
    assert.equal(t.clockSizes, undefined)
    for (const row of [...Object.values(t.brakes as Record<string, string[]>).flat(), ...t.complications]) {
      assert.ok(!/\bclock\b|\bticks?\b/i.test(row), `"${row}" needs a tracker`)
    }
  })

  test("legends read as something a character would say, with the DM's note kept apart", () => {
    for (const d of t.distortions) {
      assert.equal(d.says.split("{form}").length, 2, `${d.name}: names the object exactly once`)
      assert.ok(d.means.length > 0, `${d.name}: needs a note for the DM`)
      assert.ok(!/\b(legend|distortion|the truth|the stories say)\b/i.test(d.says), `${d.name}: "${d.says}" talks about the legend instead of telling it`)
    }
  })

  test("the SRD sentience tables and growth levels are complete", () => {
    const s = t.sentience
    const ends = (rows: [number, string][], top: number) => rows.at(-1)![0] === top && rows.every(([max], i) => i === 0 || max > rows[i - 1][0])
    assert.ok(ends(s.alignment, 100), "alignment covers 1-100")
    assert.ok(ends(s.communication, 10), "communication covers 1-10")
    assert.equal(s.senses.length, 4)
    assert.equal(s.purposes.length, 10)
    assert.equal(s.demands.length, 4)
    const g = t.growth
    for (let i = 0; i < 4; i++) assert.ok(g.awakenLevelByTier[i] <= g.exaltLevelByTier[i] && g.exaltLevelByTier[i] <= 20)
  })

  test("twist rules only name things the tables know", () => {
    for (const w of t.twists) {
      for (const goal of w.needs?.seekerGoal ?? []) assert.ok(t.seekerGoals.includes(goal), `${w.name}: unknown goal "${goal}"`)
      for (const key of Object.keys(w.sets ?? {})) assert.ok(["pieces", "sentient", "curseBelievedOnly"].includes(key), `${w.name}: unknown rule "${key}"`)
    }
  })

  test("seekers, places and powers read cleanly once rendered", () => {
    for (const s of t.seekers) {
      assert.equal(typeof s.plural, "boolean", `${s.name}: plural`)
      assert.match(s.motive, /^[a-z]/, `${s.name}: the motive is a clause that reads after "Also wants X --"`)
      assert.ok(!s.motive.endsWith("."), `${s.name}: no closing period, the sentence adds it`)
    }
    for (const p of t.places) assert.ok(typeof p.name === "string" && p.name.length > 0 && p.name.length <= 40, `${p.place}: needs a name of 40 characters or fewer`)
    const gains = t.powerDomains.flatMap((d: Record<string, { text?: string }>) => STRENGTHS.map(k => d[k].text).filter(Boolean)) as string[]
    for (const text of gains) assert.ok(!text.endsWith("."), `"${text}": no closing period, the sentence adds it`)
    for (const text of [...gains, ...t.curses.map((c: { effect: string }) => c.effect), ...t.seekers.map((s: { motive: string }) => s.motive)]) {
      assert.ok(!/\byou(r|rs|rself)?\b/i.test(text), `"${text}" speaks to the player`)
    }
    let seed = 1
    const rng = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
    for (let i = 0; i < 50; i++) {
      for (const stage of mcguffinArc(generateMcGuffin(1 + (i % 20), {}, rng), "X").quest.escalationStages!) assert.ok(!stage.includes(".."), stage)
    }
  })

  test("no names from published settings: the tables ship with the package", () => {
    const banned = ["Weave", "Nine Hells", "Feywild", "Shadowfell", "Astral Sea", "astral diamond", "Faerûn", "Faerun", "Sigil", "Avernus", "Baator", "Spelljammer", "Ravenloft", "Eberron"]
    for (const word of banned) assert.ok(!raw.toLowerCase().includes(word.toLowerCase()), `found "${word}"`)
  })
})
