/**
 * Recent picks across every campaign (data/recent-picks.json), keyed by table name ("seeds", "villains",
 * "hazards", "mcguffin.forms", ...), so a generator's rows don't repeat soon. The pure generators take a recent
 * list and report what they picked; the tool layer loads, remembers and saves here, only after its campaign
 * write succeeds, so a failed call doesn't use up a row.
 */

import fs from "fs"
import path from "path"
import { atomicWriteFileSync, readJson } from "./atomicWrite.js"
import { dataDir } from "./paths.js"

export type RecentPicks = Record<string, string[]>

/** One generator pick to remember: `keep` is how many of that table's recent picks are kept. */
export interface Pick {
  table: string
  value: string
  keep: number
}

/** Remember a third of a table: enough to stop it cycling, little enough that a fresh row is always left. */
export const keepFor = (tableSize: number) => Math.max(1, Math.floor(tableSize / 3))

const picksFile = () => path.join(dataDir, "recent-picks.json")
const legacyFile = () => path.join(dataDir, "mcguffin-history.json")

function read(file: string): RecentPicks {
  try {
    return readJson<RecentPicks>(file)
  } catch {
    // A damaged history only costs variety, never a roll: start over.
    return {}
  }
}

/** The saved recent picks; none yet (or an unreadable file) means nothing to skip. Migrates the old MacGuffin history once. */
export function loadRecentPicks(): RecentPicks {
  if (fs.existsSync(picksFile())) return read(picksFile())
  if (!fs.existsSync(legacyFile())) return {}
  const migrated = withSection({}, "mcguffin", read(legacyFile()))
  saveRecentPicks(migrated)
  return migrated
}

export function saveRecentPicks(recent: RecentPicks): void {
  fs.mkdirSync(dataDir, { recursive: true })
  atomicWriteFileSync(picksFile(), JSON.stringify(recent, null, 2))
}

/** These picks added to the saved ones (re-read now, so another table saved meanwhile survives), each table kept short. */
export function rememberPicks(picks: Pick[]): void {
  if (picks.length === 0) return
  const recent = loadRecentPicks()
  for (const { table, value, keep } of picks) recent[table] = [...(recent[table] ?? []).filter(v => v !== value), value].slice(-keep)
  saveRecentPicks(recent)
}

/** The tables under one generator's prefix ("mcguffin.forms" -> "forms"). */
export function section(recent: RecentPicks, name: string): RecentPicks {
  const prefix = `${name}.`
  return Object.fromEntries(Object.entries(recent).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]))
}

/** `recent` with one generator's tables replaced by `tables`. */
export function withSection(recent: RecentPicks, name: string, tables: Partial<RecentPicks>): RecentPicks {
  const others = Object.entries(recent).filter(([k]) => !k.startsWith(`${name}.`))
  return Object.fromEntries([...others, ...Object.entries(tables).map(([k, v]) => [`${name}.${k}`, v ?? []])])
}
