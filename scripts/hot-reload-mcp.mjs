#!/usr/bin/env node
/**
 * Build-triggered zero-downtime stdio hot-reload proxy for dnd-mcp.
 *
 * Holds the MCP stdio connection to the host (Antigravity) steady while running compiled
 * `dist/index.js` in a child process. Polls `dist/` without OS directory locks (so Windows
 * `rmSync('dist') && tsc` never hits EPERM/EBUSY). Once a fresh `tsc` build stabilizes:
 *   1. Spawns a warm standby child on the new `dist/index.js`.
 *   2. Replays the cached MCP `initialize` + `notifications/initialized` handshake internally.
 *   3. Atomically swaps traffic to the new child once ready (if startup fails, keeps old child alive).
 *   4. Retires the old child cleanly after its in-flight responses finish.
 *   5. Emits `notifications/tools/list_changed` so the host refreshes any new/changed tools.
 *
 * Never writes anything except JSON-RPC lines to stdout; diagnostics go strictly to stderr.
 */

import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..")
const distDir = path.join(repoRoot, "dist")
const distEntry = path.join(distDir, "index.js")
const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs")
const srcEntry = path.join(repoRoot, "src", "index.ts")

const POLL_MS = Number(process.env.DND_MCP_RELOAD_POLL_MS || 500)
const STABILIZE_MS = Number(process.env.DND_MCP_RELOAD_STABILIZE_MS || 600)
const RETIRE_TIMEOUT_MS = 5000

const log = msg => process.stderr.write(`[dnd-mcp-hot-reload] ${msg}\n`)

/** Walks dist/ and builds a fast fingerprint of all .js files (null while dist/index.js is missing). */
function distFingerprint() {
  if (!fs.existsSync(distEntry)) return null
  const parts = []
  const walk = dir => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        walk(full)
      } else if (ent.isFile() && ent.name.endsWith(".js")) {
        try {
          const st = fs.statSync(full)
          parts.push(`${path.relative(distDir, full)}:${Math.trunc(st.mtimeMs)}:${st.size}`)
        } catch {
          return
        }
      }
    }
  }
  walk(distDir)
  return parts.length > 0 ? parts.join("|") : null
}

function writeHost(line) {
  process.stdout.write(line.endsWith("\n") ? line : `${line}\n`)
}

function spawnTargetChild() {
  const useDist = fs.existsSync(distEntry)
  const args = useDist ? [distEntry] : [tsxCli, srcEntry]
  const child = spawn(process.execPath, args, {
    cwd: repoRoot,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  })
  child.stderr.on("data", chunk => process.stderr.write(chunk))
  return { child, mode: useDist ? "dist" : "tsx" }
}

let activeChild = null
let activeFingerprint = distFingerprint()
let cachedInitParams = null
let cachedInitializedNotif = null
let hostInitialized = false
let reloadSeq = 0
let reloading = false
let shuttingDown = false

// Track pending JSON-RPC request IDs per child so retiring children finish in-flight replies cleanly
const inFlightByChild = new Map()
const queuedForActive = []

function trackInFlight(child, id) {
  if (id === undefined || id === null) return
  let set = inFlightByChild.get(child)
  if (!set) {
    set = new Set()
    inFlightByChild.set(child, set)
  }
  set.add(String(id))
}

function untrackInFlight(child, id) {
  if (id === undefined || id === null) return
  const set = inFlightByChild.get(child)
  if (set) set.delete(String(id))
}

function retireChild(child) {
  if (!child || child.killed || child.exitCode !== null) return
  const finish = () => {
    try { child.stdin.end() } catch {}
    const timer = setTimeout(() => {
      try { if (child.exitCode === null) child.kill() } catch {}
    }, RETIRE_TIMEOUT_MS)
    timer.unref()
  }
  const set = inFlightByChild.get(child)
  if (!set || set.size === 0) {
    finish()
    return
  }
  const waitStart = Date.now()
  const iv = setInterval(() => {
    const remaining = inFlightByChild.get(child)?.size ?? 0
    if (remaining === 0 || Date.now() - waitStart >= RETIRE_TIMEOUT_MS) {
      clearInterval(iv)
      finish()
    }
  }, 40)
  iv.unref()
}

function attachActiveChild(child, mode) {
  activeChild = child
  inFlightByChild.set(child, new Set())

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
  rl.on("line", line => {
    if (!line.trim()) return
    try {
      const msg = JSON.parse(line)
      if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
        untrackInFlight(child, msg.id)
      }
    } catch {
      // forward verbatim
    }
    writeHost(line)
  })

  child.on("exit", (code, signal) => {
    inFlightByChild.delete(child)
    if (activeChild === child && !shuttingDown) {
      log(`active child (${mode}) exited unexpectedly (code=${code}, signal=${signal}); restarting...`)
      activeChild = null
      setTimeout(() => {
        if (!shuttingDown && !activeChild) {
          hotReload(distFingerprint(), true)
        }
      }, 300).unref()
    }
  })

  // Flush any host messages buffered during a restart
  while (queuedForActive.length > 0 && activeChild === child) {
    const raw = queuedForActive.shift()
    sendToChild(child, raw)
  }
}

function sendToChild(child, rawLine) {
  try {
    const msg = JSON.parse(rawLine)
    if (msg.method && msg.id !== undefined) trackInFlight(child, msg.id)
  } catch {
    // non-JSON fallback
  }
  child.stdin.write(rawLine.endsWith("\n") ? rawLine : `${rawLine}\n`)
}

/** Spawns a fresh child, replays MCP initialize handshake off-band, and hot-swaps once ready. */
function hotReload(newFingerprint, force = false) {
  if (shuttingDown || reloading) return
  if (!force && newFingerprint === activeFingerprint) return
  reloading = true

  const seq = ++reloadSeq
  const internalInitId = `__hot_reload_init_${seq}`
  const { child: nextChild, mode } = spawnTargetChild()

  // If the host hasn't even initialized yet, just attach directly
  if (!hostInitialized || !cachedInitParams) {
    const prev = activeChild
    activeFingerprint = newFingerprint
    attachActiveChild(nextChild, mode)
    retireChild(prev)
    reloading = false
    log(`reloaded (${mode}, pre-init)`)
    return
  }

  let settled = false
  const rl = readline.createInterface({ input: nextChild.stdout, crlfDelay: Infinity })

  const fail = reason => {
    if (settled) return
    settled = true
    rl.close()
    reloading = false
    log(`hot-reload #${seq} aborted (${reason}); keeping previous server alive`)
    try { nextChild.kill() } catch {}
  }

  const readyTimeout = setTimeout(() => fail("initialize handshake timed out"), 10000)
  readyTimeout.unref()

  nextChild.once("exit", (code, signal) => {
    clearTimeout(readyTimeout)
    if (!settled) fail(`exited during startup (code=${code}, signal=${signal})`)
  })

  rl.on("line", line => {
    if (!line.trim()) return
    if (!settled) {
      try {
        const msg = JSON.parse(line)
        if (msg.id === internalInitId) {
          clearTimeout(readyTimeout)
          if (msg.error) {
            fail(`initialize error: ${msg.error.message || JSON.stringify(msg.error)}`)
            return
          }
          settled = true
          // Replay notifications/initialized before swapping traffic
          if (cachedInitializedNotif) {
            nextChild.stdin.write(`${JSON.stringify(cachedInitializedNotif)}\n`)
          } else {
            nextChild.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)
          }

          // Hand over the same readline stream directly to the active handler
          const prev = activeChild
          activeFingerprint = newFingerprint
          activeChild = nextChild
          inFlightByChild.set(nextChild, new Set())

          nextChild.on("exit", (code, signal) => {
            inFlightByChild.delete(nextChild)
            if (activeChild === nextChild && !shuttingDown) {
              log(`active child (${mode}) exited unexpectedly (code=${code}, signal=${signal}); restarting...`)
              activeChild = null
              setTimeout(() => {
                if (!shuttingDown && !activeChild) hotReload(distFingerprint(), true)
              }, 300).unref()
            }
          })

          while (queuedForActive.length > 0 && activeChild === nextChild) {
            sendToChild(nextChild, queuedForActive.shift())
          }

          retireChild(prev)
          reloading = false
          log(`hot-reloaded cleanly (#${seq}, ${mode}, pid=${nextChild.pid})`)

          // Tell Antigravity to refresh tool/prompt/resource lists if anything changed
          writeHost(JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }))
          writeHost(JSON.stringify({ jsonrpc: "2.0", method: "notifications/resources/list_changed" }))
          return
        }
      } catch {
        // ignore parse noise during handshake
      }
      return
    }

    // Active phase: forward all child responses & notifications to host
    try {
      const msg = JSON.parse(line)
      if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
        untrackInFlight(nextChild, msg.id)
      }
    } catch {
      // forward verbatim
    }
    writeHost(line)
  })

  // Kick off internal initialize handshake on standby child
  const initMsg = {
    jsonrpc: "2.0",
    id: internalInitId,
    method: "initialize",
    params: cachedInitParams,
  }
  nextChild.stdin.write(`${JSON.stringify(initMsg)}\n`)
}

// Start initial child immediately
const initial = spawnTargetChild()
attachActiveChild(initial.child, initial.mode)
log(`started (${initial.mode}, pid=${initial.child.pid})`)

// Forward host stdin -> active child (caching initialize handshake for future reloads)
const hostRl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
hostRl.on("line", line => {
  if (!line.trim()) return
  try {
    const msg = JSON.parse(line)
    if (msg.method === "initialize" && msg.params) {
      cachedInitParams = msg.params
      hostInitialized = true
    } else if (msg.method === "notifications/initialized") {
      cachedInitializedNotif = msg
    }
  } catch {
    // pass through
  }
  if (activeChild && activeChild.stdin.writable) {
    sendToChild(activeChild, line)
  } else {
    queuedForActive.push(line)
  }
})

hostRl.on("close", () => {
  shuttingDown = true
  clearInterval(pollTimer)
  retireChild(activeChild)
  process.exit(0)
})

// Lock-free dist/ build watcher with stabilization debounce
let pendingFp = null
let pendingSince = 0

const pollTimer = setInterval(() => {
  if (shuttingDown || reloading) return
  const fp = distFingerprint()
  if (!fp || fp === activeFingerprint) {
    pendingFp = null
    pendingSince = 0
    return
  }
  if (fp !== pendingFp) {
    pendingFp = fp
    pendingSince = Date.now()
    return
  }
  if (Date.now() - pendingSince >= STABILIZE_MS) {
    const stableFp = pendingFp
    pendingFp = null
    pendingSince = 0
    hotReload(stableFp, false)
  }
}, POLL_MS)
pollTimer.unref()

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    shuttingDown = true
    clearInterval(pollTimer)
    retireChild(activeChild)
    process.exit(0)
  })
}
