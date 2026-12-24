import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import readline from "node:readline"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..")
const proxyScript = path.join(repoRoot, "scripts", "hot-reload-mcp.mjs")
const distEntry = path.join(repoRoot, "dist", "index.js")

describe("hot-reload stdio MCP launcher", () => {
  test("initializes, serves tool calls, hot-reloads on dist/ update, emits list_changed, and keeps serving seamlessly", async () => {
    assert.ok(fs.existsSync(distEntry), "run npm run build before running hotReloadProxy.test.ts")
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-hot-reload-"))
    const child = spawn(process.execPath, [proxyScript], {
      cwd: repoRoot,
      env: {
        ...process.env,
        DND_MCP_DATA_DIR: tmpData,
        DND_MCP_RELOAD_POLL_MS: "80",
        DND_MCP_RELOAD_STABILIZE_MS: "120",
      },
      stdio: ["pipe", "pipe", "pipe"],
    })

    const stderrLogs: string[] = []
    child.stderr.on("data", chunk => stderrLogs.push(String(chunk)))

    const pending = new Map<number, (msg: Record<string, unknown>) => void>()
    const notifications: Array<Record<string, unknown>> = []
    let notifWaiter: (() => void) | null = null

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on("line", line => {
      if (!line.trim()) return
      const msg = JSON.parse(line) as Record<string, unknown>
      if (typeof msg.id === "number" && pending.has(msg.id)) {
        const resolve = pending.get(msg.id)!
        pending.delete(msg.id)
        resolve(msg)
      } else if (typeof msg.method === "string") {
        notifications.push(msg)
        if (notifWaiter) {
          const w = notifWaiter
          notifWaiter = null
          w()
        }
      }
    })

    let nextId = 1
    const rpc = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = nextId++
        const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 8000)
        pending.set(id, msg => {
          clearTimeout(timer)
          resolve(msg)
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
      })

    try {
      // 1. Handshake
      const initRes = await rpc("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "hot-reload-test", version: "1.0.0" },
      })
      assert.ok(initRes.result, "initialize should succeed")
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)

      // 2. Call tool before reload
      const roll1 = await rpc("tools/call", { name: "roll", arguments: { notation: "1d20" } })
      assert.ok(roll1.result, "first roll should succeed")

      // 3. Touch dist/index.js mtime to trigger build-based hot reload
      const waitForListChanged = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for tools/list_changed. stderr:\n${stderrLogs.join("")}`)), 8000)
        const check = () => {
          if (notifications.some(n => n.method === "notifications/tools/list_changed")) {
            clearTimeout(timer)
            resolve()
          } else {
            notifWaiter = check
          }
        }
        check()
      })
      const now = new Date(Date.now() + 2000)
      fs.utimesSync(distEntry, now, now)
      await waitForListChanged

      // 4. Call tool after hot-reload on the exact same stdio pipe
      const roll2 = await rpc("tools/call", { name: "roll", arguments: { notation: "2d6" } })
      assert.ok(roll2.result, "post-reload roll should succeed without reconnecting")
      const fullStderr = stderrLogs.join("")
      assert.match(fullStderr, /hot-reloaded cleanly \(#1, dist/)
    } finally {
      rl.close()
      child.stdin.end()
      child.kill()
      fs.rmSync(tmpData, { recursive: true, force: true })
    }
  })
})
