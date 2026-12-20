/**
 * One-time developer script: fetches monster/equipment/magic-item data from the
 * public D&D 5e SRD API (dnd5eapi.co) and writes it to srd/<category>/<index>.json,
 * plus 2024-ruleset class/species/feat/background/armor data from Open5e's v2 API
 * (filtered to the srd-2024 document) into srd2024/<category>/<slug>.json.
 * Not run at server runtime -- re-run manually (`npm run fetch-srd`) to resync.
 */
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { srdSlugify } from "../src/srd.js"

const BASE_URL = "https://www.dnd5eapi.co/api/2014"
const CATEGORIES = ["monsters", "equipment", "magic-items", "conditions"] as const

const OPEN5E_V2_BASE = "https://api.open5e.com/v2"
// SRD 5.2 only (document srd-2024): never hand-add entries from other books or fan wikis -- the repo is public.
const OPEN5E_CATEGORIES = [
  { category: "species", endpoint: "species" },
  { category: "classes", endpoint: "classes" },
  { category: "feats", endpoint: "feats" },
  { category: "backgrounds", endpoint: "backgrounds" },
  { category: "armor", endpoint: "armor" },
  { category: "weapons", endpoint: "weapons" },
  { category: "equipment", endpoint: "items" },
  { category: "subclasses", endpoint: "classes" },
  { category: "spells", endpoint: "spells" },
  { category: "magic-items", endpoint: "magicitems" },
] as const

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const srdDir = path.join(rootDir, "srd")
const srd2024Dir = path.join(rootDir, "srd2024")

interface ListEntry {
  index: string
  name: string
  url: string
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Request to ${url} failed: ${response.status} ${response.statusText}`)
  }
  return response.json()
}

async function fetchCategory(category: string): Promise<void> {
  const { results } = (await fetchJson(`${BASE_URL}/${category}`)) as {
    results: ListEntry[]
  }

  const categoryDir = path.join(srdDir, category)
  fs.mkdirSync(categoryDir, { recursive: true })

  console.log(`Fetching ${results.length} ${category}...`)
  for (const entry of results) {
    const detail = await fetchJson(`${BASE_URL}/${category}/${entry.index}`)
    fs.writeFileSync(
      // Sanitize the API-supplied index so a bad response can't write outside srd/.
      path.join(categoryDir, `${srdSlugify(entry.index)}.json`),
      JSON.stringify(detail, null, 2),
    )
  }
  console.log(`Wrote ${results.length} ${category} to ${categoryDir}`)
}

/**
 * Paginates an Open5e v2 list endpoint (requested filtered to the 2024 SRD document) and
 * writes each result to srd2024/<category>/<slug>.json, keyed by srdSlugify(result.name) --
 * the same lookup-by-display-name convention the 2014 srd/ cache already uses. `classes` and
 * `subclasses` both read the same `/classes/` endpoint with opposite filters on `subclass_of`
 * (null vs set) -- that's the only field distinguishing a base class from a subclass in Open5e's
 * data.
 *
 * The `document__key=srd-2024` query param isn't actually enforced by every endpoint (verified:
 * `weapons` and `items` both leak srd-2014 entries alongside the identically-named srd-2024 ones,
 * which would otherwise silently overwrite the 2024 file on a name collision) -- so every result
 * is also filtered client-side against `document.key` before writing, regardless of endpoint.
 */
async function fetchOpen5eV2Category(
  category: string,
  endpoint: string,
): Promise<void> {
  const categoryDir = path.join(srd2024Dir, category)
  fs.mkdirSync(categoryDir, { recursive: true })

  let url: string | null =
    `${OPEN5E_V2_BASE}/${endpoint}/?document__key=srd-2024&limit=50`
  let written = 0
  while (url) {
    const page = (await fetchJson(url)) as {
      results: Array<{
        name: string
        subclass_of?: unknown
        document?: { key?: string }
      }>
      next: string | null
    }
    for (const entry of page.results) {
      if (entry.document?.key !== "srd-2024") {
        continue
      }
      if (category === "classes" && entry.subclass_of) {
        continue
      }
      if (category === "subclasses" && !entry.subclass_of) {
        continue
      }
      fs.writeFileSync(
        path.join(categoryDir, `${srdSlugify(entry.name)}.json`),
        JSON.stringify(entry, null, 2),
      )
      written++
    }
    url = page.next
  }
  console.log(`Wrote ${written} ${category} to ${categoryDir}`)
}

for (const category of CATEGORIES) {
  await fetchCategory(category)
}

for (const { category, endpoint } of OPEN5E_CATEGORIES) {
  await fetchOpen5eV2Category(category, endpoint)
}
