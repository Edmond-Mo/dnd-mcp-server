// End-to-end check of the real server over stdio: the full tool/prompt/resource surface against a
// committed snapshot, then one scripted session. The server runs as a child process (importing
// index.ts here would hang the test runner on stdin), against a throwaway data folder.
// UPDATE_SURFACE=1 rewrites the snapshot after an intended surface change.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, before, describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const surfaceFile = path.join(repoRoot, "src/__fixtures__/surface.json")
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-mcp-smoke-"))
const client = new Client({ name: "smoke-test", version: "0.0.0" })

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args })
  const text = (result.content as Array<{ type: string; text?: string }>).map(c => c.text ?? "").join("\n")
  assert.ok(!result.isError, `${name} failed: ${text}`)
  return text
}

before(async () => {
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", path.join(repoRoot, "src/index.ts")],
    cwd: repoRoot,
    env: { ...(process.env as Record<string, string>), DND_MCP_DATA_DIR: dataDir },
    stderr: "ignore",
  }))
})

after(async () => {
  await client.close()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

describe("server smoke", () => {
  test("tool, prompt and resource surface matches the snapshot", async () => {
    const surface = {
      tools: (await client.listTools()).tools.map(t => t.name).sort(),
      prompts: (await client.listPrompts()).prompts.map(p => p.name).sort(),
      resources: (await client.listResources()).resources.map(r => r.uri).sort(),
      resourceTemplates: (await client.listResourceTemplates()).resourceTemplates.map(r => r.uriTemplate).sort(),
    }
    if (process.env.UPDATE_SURFACE) fs.writeFileSync(surfaceFile, JSON.stringify(surface, null, 2) + "\n")
    assert.deepEqual(surface, JSON.parse(fs.readFileSync(surfaceFile, "utf8")))
  })

  test("roll_encounter never rolls a deadly group past the cap", async () => {
    for (let i = 0; i < 15; i++) {
      const text = await call("roll_encounter", { partyLevels: [1, 1], difficulty: "deadly" })
      const result = JSON.parse(text.slice(text.indexOf("\n") + 1))
      assert.ok(result.adjustedXP <= 1.5 * result.partyThresholds.deadly, text)
    }
  })

  test("a scripted session runs end to end", async () => {
    const read = async (uri: string) => JSON.parse(((await client.readResource({ uri })).contents[0] as { text: string }).text)
    await call("start_campaign", { name: "Smoke Campaign" })
    await call("create_character_from_srd", {
      name: "Mira",
      species: "Elf",
      class: "Fighter",
      background: "Acolyte",
      abilityScores: { str: 15, dex: 14, con: 13, int: 10, wis: 12, cha: 8 },
      abilityScoreIncrease: { int: 2, wis: 1 },
      skillProficiencies: ["Athletics", "Perception"],
      classEquipmentChoice: "B",
      backgroundEquipmentChoice: "A",
      isPlayerCharacter: true,
    })
    await call("party_member", { name: "Mira" })
    assert.match(await call("character_ability_check", { name: "Mira", ability: "str", skill: "Athletics", dc: 10 }), /Mira Athletics check/)

    await call("start_encounter", { combatants: [{ name: "Goblin 1", monster: "Goblin", team: "enemies" }], includeParty: true })
    // A staged fight resets the wandering-encounter clock and starts its lull, like a rolled one.
    assert.deepEqual(JSON.parse(await call("get_campaign")).encounterClock, { tempo: "steady", nextFightChance: "0/20", quietChecks: 0, lull: 1 })
    // One round in initiative order, as the DM would run it: whoever is up acts, then next_turn.
    for (let turn = 0; turn < 2; turn++) {
      const { currentTurn, combatants } = await read("dnd://encounter/current")
      const hp = (name: string) => combatants.find((c: { name: string; hp: number }) => c.name === name).hp
      if (currentTurn.name === "Goblin 1") {
        if (hp("Goblin 1") > 0) await call("encounter_attack", { attacker: "Goblin 1", target: "Mira", action: "Scimitar" })
      } else if (hp("Mira") === 0) {
        await call("character_death_save", { name: "Mira" })
      } else if (hp("Goblin 1") > 0) {
        await call("encounter_attack", { attacker: "Mira", target: "Goblin 1", ability: "str", damageNotation: "1d8+2" })
      }
      await call("next_turn")
    }
    await call("apply_damage", { name: "Goblin 1", amount: 100 })
    assert.match(await call("loot_creature", { target: "all", lootedBy: "Mira" }), /^Goblin 1 carried/)
    assert.equal((await read("dnd://encounter/current")).currentTurn.name !== undefined, true)
    assert.match(await call("end_encounter", { chaosDelta: 1, logText: "Mira held the bridge." }), /xp/i)
    assert.equal(JSON.parse(await call("get_campaign")).chaos, 6)

    assert.match(await call("upsert_npc", { name: "Old Tam", description: "A ferryman", disposition: "wary" }), /"created":true/)
    assert.match(await call("upsert_npc", { name: "Old Tam", disposition: "grateful" }), /"created":false.*"description":"A ferryman"/)
    assert.match(await call("upsert_npc", { name: "Old Tam", remove: true }), /"removed":true/)

    assert.equal((await read("dnd://srd/2014/monster/Goblin")).name, "Goblin")
    assert.equal((await read("dnd://character/Mira")).name, "Mira")
    assert.deepEqual((await read("dnd://party")).party.map((p: { name: string }) => p.name), ["Mira"])

    // A rolled fight runs straight from the check, party included, and is spent once started.
    let fight: { monster: string; count: number } | undefined
    for (let i = 0; i < 80 && !fight; i++) {
      const text = await call("encounter_check", {})
      const check = JSON.parse(text.slice(text.indexOf("\n") + 1))
      if (check.outcome === "fight") fight = check.encounter
    }
    assert.ok(fight, "no fight in 80 checks")
    const started = await call("start_encounter", { fromCheck: true, includeParty: true })
    const names = JSON.parse(started.slice(started.indexOf("\n") + 1)).combatants.map((c: { name: string }) => c.name).sort()
    assert.deepEqual(names, [...(fight.count === 1 ? [fight.monster] : Array.from({ length: fight.count }, (_, i) => `${fight!.monster} ${i + 1}`)), "Mira"].sort())
    await call("discard_encounter")
    const again = await client.callTool({ name: "start_encounter", arguments: { fromCheck: true } })
    assert.ok(again.isError)

    await call("party_long_rest")
    await call("close_session", { recap: "Mira cut down a goblin and rested." })

    assert.ok(fs.existsSync(path.join(dataDir, "characters", "mira.json")))
    assert.ok(fs.readdirSync(path.join(dataDir, "campaigns")).length === 1)
  })
})
