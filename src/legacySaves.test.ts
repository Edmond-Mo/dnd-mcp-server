// Saves written by older code must keep loading: each fixture in __fixtures__/legacy was written by
// the code as it was before the rules-engine refactor. A load + save round trip may add fields
// (new optional state gets defaults) but must never drop or change one that was there.
import "./testDataDir.js"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, test } from "node:test"
import { fileURLToPath } from "node:url"
import { Campaign } from "./campaign.js"
import { Character } from "./character.js"
import { Encounter } from "./encounter.js"

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__/legacy")
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(fixtureDir, name), "utf8"))

/** Every key and value in `expected` is present in `actual`; extra keys in `actual` are fine. */
function assertSuperset(actual: unknown, expected: unknown, at = "$"): void {
  if (expected === null || typeof expected !== "object") {
    assert.deepEqual(actual, expected, at)
    return
  }
  assert.ok(actual !== null && typeof actual === "object", `${at} is missing`)
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual) && actual.length === expected.length, `${at} length changed`)
  }
  for (const [key, value] of Object.entries(expected)) {
    assertSuperset((actual as Record<string, unknown>)[key], value, `${at}.${key}`)
  }
}

const roundTrip = (value: { toJSON(): unknown }) => JSON.parse(JSON.stringify(value.toJSON()))

describe("legacy saves", () => {
  test("a character loads and round-trips without losing state", () => {
    const saved = fixture("character.json")
    assertSuperset(roundTrip(Character.fromJSON(saved)), saved)
  })

  test("an encounter snapshot loads and round-trips without losing state", () => {
    const saved = fixture("encounter.json")
    const encounter = Encounter.fromJSON(saved)
    assert.equal(encounter.getCurrentTurn().name, saved.combatants[saved.turnIndex].name)
    assertSuperset(roundTrip(encounter), saved)
  })

  test("a campaign loads and round-trips without losing state", () => {
    const saved = fixture("campaign.json")
    assertSuperset(roundTrip(Campaign.fromJSON(saved)), saved)
  })
})
