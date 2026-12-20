/** Opt-in live Claude Code host test. Only synthetic fiction leaves this process; no saved game is loaded. */
import { spawn, spawnSync } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { abilityModifier } from "../src/character.js"
import { CompanionDispatchSession, probeCharacter, type DispatchPacket } from "../src/companionDispatch.js"

import { verifyCompanionTrace, type HostTraceEvent } from "./companionHostTrace.js"
import { companionAgents } from "./companionAgent.js"

const cwd = await mkdtemp(join(tmpdir(), "dnd-dispatch-host-"))
const session = new CompanionDispatchSession()

async function dispatch(packet: DispatchPacket) {
  const prompt = "Invoke the companion subagent exactly once using the Agent tool with subagent_type companion. " +
    "Give it only this packet and its instructions, without inheriting your conversation. Do not roleplay it yourself. " +
    "After it returns, output its JSON verbatim without markdown. Packet: " + JSON.stringify(packet)
  const args = ["--print", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
    "--setting-sources", "", "--settings", '{"disableAllHooks":true}', "--disable-slash-commands",
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--tools", "Agent", "--allowedTools", "Agent",
    "--agents", JSON.stringify(companionAgents), "--system-prompt", "You are a host integration test dispatcher. Use the companion agent; never fabricate its result."]
  const events: HostTraceEvent[] = []
  let buffer = ""
  const child = spawn("claude", args, { cwd, stdio: ["pipe", "pipe", "pipe"] })
  const completion = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 2000).unref(); reject(new Error("Host dispatch timed out after 55 seconds")) }, 55_000)
    child.stdout.on("data", chunk => {
      buffer += chunk.toString()
      let end: number
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
        try { events.push(JSON.parse(line)) } catch { /* non-JSON diagnostic, never evidence */ }
      }
    })
    // Drain diagnostics without exposing local configuration or auth details in the report.
    child.stderr.resume()
    child.once("error", error => { clearTimeout(timer); reject(error) })
    child.once("close", code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Claude exited with status ${code}`)) })
  })
  child.stdin.end(prompt)
  try {
    await completion
    const { response, invocationId } = verifyCompanionTrace(events)
    const result = session.complete(packet.requestId, response)
    assert.equal(result.status, "ready", JSON.stringify(result))
    console.log(JSON.stringify({ kind: packet.kind, invocationId, processId: child.pid, response: result.response }))
    return result.response!
  } catch (error) {
    // An invalid completion already consumes the request; report host failures when still pending.
    try { session.fail(packet.requestId, error instanceof Error ? error.message : "Host failure") } catch {}
    throw error
  }
}

try {
  const auth = spawnSync("claude", ["auth", "status"], { cwd, encoding: "utf8", timeout: 10_000 })
  if (auth.error) throw auth.error
  let loggedIn = false
  try { loggedIn = JSON.parse(auth.stdout).loggedIn === true } catch { /* unknown auth state fails closed */ }
  if (!loggedIn) throw new Error("Claude Code is not authenticated. Run claude auth login, then retry this host test.")
  await dispatch(session.probe())
  const companion = probeCharacter()
  const before = JSON.stringify(companion)
  const plan = session.beginConversation([companion], { relevantCompanions: [companion.name] })
  const answer = await dispatch(session.prepare(companion, "A goblin blocks the doorway. The human hero has not chosen an action.",
    "Propose watching the goblin for sudden movement, without resolving the check or acting for the hero.", ["goblin"]))
  assert.equal(JSON.stringify(companion), before, "Agent changed companion state")
  // Only the parent has this MCP connection. Resolve a synthetic check without loading saves.
  const dm = new Client({ name: "companion-host-test-dm", version: "1" })
  try {
    await dm.connect(new StdioClientTransport({ command: process.execPath,
      args: ["--import", "tsx", fileURLToPath(new URL("../src/index.ts", import.meta.url))], stderr: "pipe",
      env: { ...process.env, DND_MCP_DATA_DIR: cwd } as Record<string, string> }))
    const check = await dm.callTool({ name: "roll_check", arguments: { dc: 12, modifier: abilityModifier(companion.abilityScores.wis) } })
    assert.notEqual(check.isError, true)
    const content = check.content as { type: string; text: string }[]
    const result = JSON.parse(content.at(-1)!.text) // reply() sends the readable line first, the JSON last
    const scene = session.renderConversation(plan.turnId, [
      { kind: "narration", text: "You stand beside the doorway." },
      ...(answer.dialogue.trim() ? [{ kind: "companion", speaker: companion.name }] : []),
      { kind: "mechanics", text: `Perception: ${result.roll.total} — ${result.success ? "success" : "failure"}.`, sourceTool: "roll_check" },
    ])
    assert.equal(scene.awaitingPlayer, true)
    console.log(JSON.stringify({ status: "passed", dmCheck: check, scene,
      scope: "Claude Code Agent trace + contract + parent-only MCP check; not a Codex native-agent test. Review dialogue for player agency and knowledge." }))
  } finally {
    await dm.close()
  }
} catch (error) {
  console.error(JSON.stringify({ status: "failed", fallbackRequired: true, reason: error instanceof Error ? error.message : "Unknown failure" }))
  process.exitCode = 1
} finally {
  await rm(cwd, { recursive: true, force: true })
}
