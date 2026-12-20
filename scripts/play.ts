/** Launch an interactive Claude Code DM session with the tool-free companion subagent configured. Extra args pass through to claude. */
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { COMPANION_AGENT, companionAgents } from "./companionAgent.js"

const repo = fileURLToPath(new URL("..", import.meta.url))

// The dnd-mcp server is registered against dist/, so a missing build means no MCP tools in the session.
if (!existsSync(new URL("../dist/index.js", import.meta.url))) {
  console.error("dist/index.js not found. Run npm run build first.")
  process.exit(1)
}

const dispatchPrompt =
  `Companion dispatch host: this session defines a named subagent "${COMPANION_AGENT}" with an empty tool list. ` +
  `For companion_dispatch_probe and every companion turn, call the Agent tool with subagent_type "${COMPANION_AGENT}", ` +
  "passing only the packet JSON returned by the server (no conversation history, campaign notes or secrets). " +
  "Never use another agent type for companion dispatch, and never write the companion's reply yourself. " +
  "Pass the agent's JSON reply to companion_dispatch_complete unchanged. " +
  "If the Agent call errors, times out or returns no valid JSON, report the failure and follow the fallback policy."

const child = spawn("claude", [
  "--agents", JSON.stringify(companionAgents),
  "--append-system-prompt", dispatchPrompt,
  ...process.argv.slice(2),
], { cwd: repo, stdio: "inherit" })

child.once("error", error => {
  console.error(`Could not start claude: ${error.message}`)
  process.exit(1)
})
child.once("exit", (code, signal) => process.exit(signal ? 1 : code ?? 0))
