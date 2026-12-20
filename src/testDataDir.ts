// Import first in any test file that can reach a store: paths.ts reads DND_MCP_DATA_DIR once at
// import, so this must run before it. Always overrides, so no test run ever touches real saves.
import fs from "fs"
import os from "os"
import path from "path"

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-mcp-test-"))
process.env.DND_MCP_DATA_DIR = dir
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }))
