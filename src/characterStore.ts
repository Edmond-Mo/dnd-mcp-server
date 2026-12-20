import fs from "fs"
import path from "path"
import { slugifyName } from "./slug.js"
import { atomicWriteFileSync, readAllJson, readJson } from "./atomicWrite.js"
import { Character, type CharacterOptions } from "./character.js"
import { fuzzyMatch } from "./fuzzyMatch.js"
import { dataDir } from "./paths.js"

const charactersDir = path.join(dataDir, "characters")

export function slugify(name: string): string {
  return slugifyName(name, "Character")
}

export function save(character: Character): void {
  fs.mkdirSync(charactersDir, { recursive: true })
  atomicWriteFileSync(
    path.join(charactersDir, `${slugify(character.name)}.json`),
    JSON.stringify(character, null, 2),
  )
}

export function load(name: string): Character {
  const filePath = path.join(charactersDir, `${slugify(name)}.json`)
  if (!fs.existsSync(filePath)) {
    throw new Error(`Character file not found: ${filePath}`)
  }

  return Character.fromJSON(readJson<CharacterOptions>(filePath))
}

export function exists(name: string): boolean {
  const filePath = path.join(charactersDir, `${slugify(name)}.json`)
  return fs.existsSync(filePath)
}

export function loadOrThrow(name: string): Character {
  if (!exists(name)) {
    const suggestion = fuzzyMatch(name, listCharacters().characters.map(c => c.name))
    throw new Error(
      `Character "${name}" does not exist.` +
        (suggestion ? ` Did you mean "${suggestion}"?` : " Call list_characters to see who exists."),
    )
  }

  return load(name)
}

/** Every saved character, for a roster listing. Unreadable files are reported in `skipped` (see readAllJson). */
export function listCharacters(): { characters: Character[]; skipped: string[] } {
  const { items, skipped } = readAllJson<CharacterOptions>(charactersDir)
  const characters: Character[] = []
  for (const json of items) {
    try {
      characters.push(Character.fromJSON(json))
    } catch (err) {
      skipped.push(`${(json as { name?: unknown })?.name ?? "(unnamed)"}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { characters, skipped }
}

export function deleteCharacter(name: string): void {
  if (!exists(name)) {
    throw new Error(`Character "${name}" does not exist.`)
  }

  fs.unlinkSync(path.join(charactersDir, `${slugify(name)}.json`))
}
