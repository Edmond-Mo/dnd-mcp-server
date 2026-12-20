import { describe, test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { isDefeatedNPC } from "./campaign.js"

/** Content lint for the lore tables the random generators roll on: motives, table sizes and mood tags. */
const lore = (file: string) => JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore", file), "utf-8"))
const bbegs: { name: string; archetype?: string; description: string; disposition: string; motive?: string; trueGoal: string; minions: string[] }[] = lore("bbegs.json")
const npcs: { name: string; description: string; disposition: string; motive?: string }[] = lore("npcs.json")
const npcTables = lore("npc-tables.json")
const encounterTables: Record<"hazards" | "discoveries", { text: string; mood: string }[]> = lore("encounter-tables.json")
const aftermathFile = lore("aftermath.json")
// Either shape: a bare list, or { aftermath, villainWon }.
const aftermath: { name: string; mood?: string }[] = Array.isArray(aftermathFile) ? aftermathFile : Object.values(aftermathFile).flat() as { name: string; mood?: string }[]
const { moods: MOODS, moodsByTone } = lore("mcguffin-tables.json") as { moods: string[]; moodsByTone: Record<string, string[]> }

const unique = (items: string[], label: string) => assert.equal(new Set(items).size, items.length, `${label} has duplicate entries`)

describe("lore content", () => {
  test("no villain or NPC reads as defeated when it enters a campaign", () => {
    for (const n of [...bbegs, ...npcs]) assert.ok(!isDefeatedNPC(n), `${n.name} reads as defeated: "${n.disposition}"`)
  })

  test("a disposition is an attitude: short, never an explanation (a calamity's is one word; why it can't bargain goes in its description)", () => {
    for (const n of [...bbegs, ...npcs]) {
      assert.ok(!/^N\/A\b/.test(n.disposition), `${n.name}: "${n.disposition}"`)
      assert.ok(n.disposition.length <= 130, `${n.name}'s disposition is over 130 characters`)
    }
    for (const b of bbegs.filter(b => b.archetype === "calamity")) assert.match(b.disposition, /^[a-z-]+$/, b.name)
  })

  test("every BBEG has a short public motive that isn't its true goal", () => {
    for (const b of bbegs) {
      assert.ok(b.motive && b.motive.trim().length > 10, `${b.name} needs a motive`)
      assert.notEqual(b.motive, b.trueGoal, b.name)
      assert.ok(b.motive.split(/\s+/).length <= 20, `${b.name}'s motive is over 20 words`)
    }
    unique(bbegs.map(b => b.motive!), "BBEG motives")
  })

  test("every minion NPC has a motive", () => {
    const byName = new Map(npcs.map(n => [n.name, n]))
    for (const name of new Set(bbegs.flatMap(b => b.minions))) {
      assert.ok(byName.get(name)?.motive?.trim(), `minion ${name} needs a motive in npcs.json`)
    }
  })

  test("the NPC and hoard tables are big enough not to repeat in a few rolls", () => {
    const sizes: Record<string, number> = { manners: 30, quirks: 30, drives: 30, firstNames: 80, surnames: 50 }
    for (const [key, min] of Object.entries(sizes)) {
      assert.ok(npcTables[key].length >= min, `${key} should have at least ${min} rows`)
      unique(npcTables[key], key)
    }
    const valuables: Record<string, string[]> = lore("loot-tables.json").hoard.valuables
    for (const band of ["10", "25"]) assert.ok(valuables[band].length >= 10, `${band} gp valuables should have at least 10`)
    unique(Object.values(valuables).flat(), "hoard valuables")
  })

  test("hazards, discoveries and aftermath carry a valid mood, enough for every tone", () => {
    for (const [kind, rows] of Object.entries(encounterTables)) {
      for (const row of rows) assert.ok(MOODS.includes(row.mood), `${kind}: "${row.text}" has mood ${row.mood}`)
      unique(rows.map(r => r.text), kind)
      for (const [tone, moods] of Object.entries(moodsByTone)) {
        for (const mood of moods) assert.ok(rows.filter(r => r.mood === mood).length >= 3, `${kind} needs 3+ ${mood} rows (${tone})`)
      }
    }
    for (const a of aftermath) assert.ok(a.mood && MOODS.includes(a.mood), `aftermath ${a.name} has mood ${a.mood}`)
  })

  test("every tone keeps enough hazards, aftermath and villainWon rows after its mood filter", () => {
    const tables = { hazards: [encounterTables.hazards, 12], aftermath: [aftermathFile.aftermath, 4], villainWon: [aftermathFile.villainWon, 3] } as const
    for (const [tone, moods] of Object.entries(moodsByTone)) {
      for (const [kind, [rows, min]] of Object.entries(tables)) {
        const n = (rows as { mood: string }[]).filter(r => moods.includes(r.mood)).length
        assert.ok(n >= min, `${tone} has ${n} ${kind} rows, needs ${min}`)
      }
    }
  })

  test("no names from published settings", () => {
    const banned = ["Weave", "Nine Hells", "Feywild", "Shadowfell", "Astral Sea", "Faerûn", "Faerun", "Sigil", "Avernus", "Baator", "Spelljammer", "Ravenloft", "Eberron"]
    const text = JSON.stringify([bbegs.map(b => b.motive), npcs.map(n => n.motive), npcTables, encounterTables, aftermath])
    for (const name of banned) assert.ok(!text.includes(name), `lore mentions ${name}`)
  })
})

describe("content topics on rolled rows", () => {
  test("every mood-tagged row carries topics (an empty list means reviewed, nothing applies), all ids from lore/content-topics.json", () => {
    const known = new Set((lore("content-topics.json") as { id: string }[]).map(t => t.id))
    const bad: string[] = []
    const walk = (node: unknown, where: string) => {
      if (Array.isArray(node)) node.forEach((n, i) => walk(n, `${where}[${i}]`))
      else if (node && typeof node === "object") {
        if ("mood" in node && !Array.isArray((node as { topics?: unknown }).topics)) bad.push(`${where}: no topics`)
        for (const [k, v] of Object.entries(node)) {
          if (k === "topics") (Array.isArray(v) ? v : [v]).filter(t => !known.has(t as string)).forEach(t => bad.push(`${where}: ${t}`))
          else walk(v, `${where}.${k}`)
        }
      }
    }
    for (const file of ["seed-complications.json", "encounter-tables.json", "aftermath.json", "mcguffin-tables.json"]) walk(lore(file), file)
    assert.deepEqual(bad, [])
  })
})

describe("DM guidance", () => {
  test("every story tool is named in the DM persona, so no generator goes unused", () => {
    const persona = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../dm-persona.md"), "utf-8")
    const STORY_TOOLS = [
      "oracle", "encounter_check", "roll_encounter", "roll_npc", "suggest_encounter_difficulty", "generate_loot", "generate_hoard", "generate_mcguffin",
      "generate_companion", "loot_creature", "upsert_quest", "upsert_npc", "upsert_location", "add_secret", "reveal_secret", "close_session", "set_campaign",
      "award_xp", "lore_seed_choices", "start_campaign", "end_encounter", "add_log_entry", "level_up_character", "create_character_from_srd",
    ]
    assert.deepEqual(STORY_TOOLS.filter(t => !persona.includes(`\`${t}`)), [])
  })
})

describe("lore references", () => {
  test("every villain's lieutenants, tied places and hook, and every seed's starting place, name a lore entry that exists", () => {
    const names = (file: string) => new Set((lore(file) as { name: string }[]).map(e => e.name))
    const [npcNames, places, hooks] = [names("npcs.json"), names("locations.json"), names("quests.json")]
    const seeds = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../campaign-seeds.json"), "utf-8")) as { id: string; startingLocations: string[] }[]
    const full = bbegs as unknown as { name: string; minions: string[]; tiedLocations: string[]; hook: string }[]
    const dangling = [
      ...full.flatMap(b => [...b.minions.filter(m => !npcNames.has(m)), ...b.tiedLocations.filter(l => !places.has(l)), ...(hooks.has(b.hook) ? [] : [b.hook])].map(x => `${b.name}: ${x}`)),
      ...seeds.flatMap(s => s.startingLocations.filter(l => !places.has(l)).map(l => `${s.id}: ${l}`)),
    ]
    assert.deepEqual(dangling, [])
  })
})
