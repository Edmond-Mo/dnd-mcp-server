import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { identity, mergeJson, type MergeReport } from "../scripts/mergeJson.js"

describe("mergeJson (scripts/mergeJson.ts)", () => {
  test("appends array entries and skips duplicates by text or identifying field, ignoring case", () => {
    const report: MergeReport = {}
    const merged = mergeJson(
      { words: ["Ash", "Bone"], rows: [{ name: "Cube", mood: "eerie" }] },
      { words: ["ash ", "Coal"], rows: [{ name: "cube", mood: "funny" }, { name: "Mask", mood: "grim" }] },
      {},
      report,
    )
    assert.deepEqual(merged, { words: ["Ash", "Bone", "Coal"], rows: [{ name: "Cube", mood: "eerie" }, { name: "Mask", mood: "grim" }] })
    assert.deepEqual(report, { words: { added: 1, dropped: 1 }, rows: { added: 1, dropped: 1 } })
  })

  test("merges nested objects key by key; the base keeps its scalars and gains new keys", () => {
    const merged = mergeJson({ n: 1, brakes: { gate: ["a"] } }, { n: 2, brakes: { gate: ["a", "b"], will: ["c"] }, extra: true })
    assert.deepEqual(merged, { n: 1, brakes: { gate: ["a", "b"], will: ["c"] }, extra: true })
  })

  test("a paired follower moves with its leader and is never deduped on its own", () => {
    const merged = mergeJson(
      { limits: ["Once a day.", "Only at night."], limitGroups: ["meter", "gate"] },
      { limits: ["once a day.", "Only underground.", "Three charges."], limitGroups: ["meter", "gate", "meter"] },
      { limits: "limitGroups" },
    )
    assert.deepEqual(merged, {
      limits: ["Once a day.", "Only at night.", "Only underground.", "Three charges."],
      limitGroups: ["meter", "gate", "gate", "meter"],
    })
  })

  test("paired arrays of different lengths are refused, so they can't fall out of step", () => {
    assert.throws(() => mergeJson({ a: ["x"], b: [] }, { a: [], b: [] }, { a: "b" }), /differ in length/)
  })

  test("objects without an identifying field match on their whole value", () => {
    assert.equal(identity({ spell: "Shield" }), JSON.stringify({ spell: "Shield" }))
    assert.equal(identity({ form: " A Cube " }), "form:a cube")
  })
})
