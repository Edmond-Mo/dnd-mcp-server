import path from "path"
import { fileURLToPath } from "url"

/**
 * Root of all runtime state (characters, campaigns, the active encounter). Defaults to the repo's
 * gitignored data/ folder; DND_MCP_DATA_DIR moves it (a packaged install, or a throwaway folder for
 * smoke tests that must not touch a real campaign).
 */
export const dataDir =
  process.env.DND_MCP_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "../data")
