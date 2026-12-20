/**
 * Merges an additions JSON file into a base JSON file, dropping duplicates (developer tool, not shipped).
 *
 *   npx tsx scripts/mergeJson.ts <base.json> <additions.json> [--out <file>] [--paired <list>:<list>]...
 *
 * Objects merge key by key (the base keeps its scalars); arrays are appended, skipping any entry the
 * merged array already has. Entries match case-insensitively on their identity: a string's text, or
 * an object's `name`, `form`, `place` or `domain` (else the whole object). `--paired limits:limitGroups`
 * keeps two parallel arrays in step: the second follows the first entry by entry and is never deduped
 * on its own. Without --out, the base file is overwritten.
 */

import fs from "fs"

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

const IDENTITY_KEYS = ["name", "form", "place", "domain"]

/** What makes two entries the same: a string's text, or an object's identifying field. */
export function identity(entry: Json): string {
  if (typeof entry === "string") return entry.trim().toLowerCase()
  if (entry && typeof entry === "object" && !Array.isArray(entry)) {
    const key = IDENTITY_KEYS.find(k => typeof entry[k] === "string")
    if (key) return `${key}:${(entry[key] as string).trim().toLowerCase()}`
  }
  return JSON.stringify(entry)
}

export interface MergeReport {
  /** Per array path: how many entries were added and how many were dropped as duplicates. */
  [path: string]: { added: number; dropped: number }
}

/** Merges `additions` into `base` (neither is changed). `paired` maps a leader array's key to its follower's. */
export function mergeJson(base: Json, additions: Json, paired: Record<string, string> = {}, report: MergeReport = {}, path = ""): Json {
  if (Array.isArray(base) && Array.isArray(additions)) {
    const seen = new Set(base.map(identity))
    const merged = [...base]
    let dropped = 0
    for (const entry of additions) {
      if (seen.has(identity(entry))) dropped++
      else {
        seen.add(identity(entry))
        merged.push(entry)
      }
    }
    report[path || "(root)"] = { added: merged.length - base.length, dropped }
    return merged
  }
  if (isObject(base) && isObject(additions)) {
    const followers = new Set(Object.values(paired))
    const merged: { [key: string]: Json } = { ...base }
    for (const [key, value] of Object.entries(additions)) {
      if (followers.has(key)) continue // merged together with its leader below
      const at = path ? `${path}.${key}` : key
      if (!(key in base)) {
        merged[key] = value
        if (Array.isArray(value)) report[at] = { added: value.length, dropped: 0 }
      } else if (paired[key]) {
        mergePaired(merged, base, additions, key, paired[key], at, report)
      } else {
        merged[key] = mergeJson(base[key], value, paired, report, at)
      }
    }
    return merged
  }
  return base // a scalar, or mismatched shapes: the base wins
}

/** A leader array and its parallel follower: an added leader entry brings its follower entry with it. */
function mergePaired(merged: { [key: string]: Json }, base: { [key: string]: Json }, additions: { [key: string]: Json }, leader: string, follower: string, at: string, report: MergeReport) {
  const [baseLead, addLead, baseFollow, addFollow] = [base[leader], additions[leader], base[follower] ?? [], additions[follower] ?? []]
  if (![baseLead, addLead, baseFollow, addFollow].every(Array.isArray)) throw new Error(`--paired ${leader}:${follower}: both must be arrays.`)
  const [bl, al, bf, af] = [baseLead, addLead, baseFollow, addFollow] as Json[][]
  if (bl.length !== bf.length || al.length !== af.length) throw new Error(`--paired ${leader}:${follower}: the two arrays differ in length.`)
  const seen = new Set(bl.map(identity))
  const lead = [...bl]
  const follow = [...bf]
  let dropped = 0
  al.forEach((entry, i) => {
    if (seen.has(identity(entry))) return void dropped++
    seen.add(identity(entry))
    lead.push(entry)
    follow.push(af[i])
  })
  merged[leader] = lead
  merged[follower] = follow
  report[at] = { added: lead.length - bl.length, dropped }
}

const isObject = (v: Json): v is { [key: string]: Json } => !!v && typeof v === "object" && !Array.isArray(v)

function main(argv: string[]) {
  const files: string[] = []
  const paired: Record<string, string> = {}
  let out: string | undefined
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") out = argv[++i]
    else if (argv[i] === "--paired") {
      const [leader, follower] = (argv[++i] ?? "").split(":")
      if (!leader || !follower) throw new Error("--paired needs <leader>:<follower>, e.g. limits:limitGroups")
      paired[leader] = follower
    } else files.push(argv[i])
  }
  if (files.length !== 2) throw new Error("Usage: tsx scripts/mergeJson.ts <base.json> <additions.json> [--out <file>] [--paired <a>:<b>]")
  const [basePath, addPath] = files
  const read = (p: string) => JSON.parse(fs.readFileSync(p, "utf-8")) as Json
  const report: MergeReport = {}
  const merged = mergeJson(read(basePath), read(addPath), paired, report)
  fs.writeFileSync(out ?? basePath, JSON.stringify(merged, null, 2) + "\n")
  for (const [at, { added, dropped }] of Object.entries(report)) console.log(`${at}: +${added}${dropped ? `, ${dropped} duplicate(s) skipped` : ""}`)
}

if (process.argv[1]?.endsWith("mergeJson.ts")) main(process.argv.slice(2))
