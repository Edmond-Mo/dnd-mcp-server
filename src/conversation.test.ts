import { test } from "node:test"
import assert from "node:assert/strict"
import { Character } from "./character.js"
import { ConversationTurn } from "./conversation.js"

function character(name: string, player = false) {
  return new Character({ name, isPlayerCharacter: player, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
    maxHP: 10, ac: 10, persona: { voice: "Brief" } })
}
const roster = [character("Hero", true), character("Kael"), character("Wick"), character("Mira")]

test("direct address wins; group replies are relevant, unique, capped at two, and never human", () => {
  assert.deepEqual(new ConversationTurn(roster, { addressedTo: "wick", relevantCompanions: ["Kael"] }).plan.speakers, ["Wick"])
  assert.deepEqual(new ConversationTurn(roster, { relevantCompanions: ["Hero", "Kael", "kael", "Wick", "Mira"] }).plan.speakers, ["Kael", "Wick"])
  assert.deepEqual(new ConversationTurn(roster, {}).plan.speakers, [])
  assert.deepEqual(new ConversationTurn(roster, { addressedTo: "Innkeeper", relevantCompanions: ["Kael"] }).plan.speakers, [])
})

test("rules and unresolved actions don't trigger a chorus; combat follows the current actor", () => {
  for (const mode of ["rules", "action"] as const) {
    assert.deepEqual(new ConversationTurn(roster, { mode, relevantCompanions: ["Kael"] }).plan.speakers, [])
  }
  assert.deepEqual(new ConversationTurn(roster, { mode: "action", actionResolved: true, relevantCompanions: ["Kael"] }).plan.speakers, ["Kael"])
  assert.deepEqual(new ConversationTurn(roster, { mode: "combat", actingCharacter: "Wick", relevantCompanions: ["Kael"] }).plan.speakers, ["Wick"])
  assert.deepEqual(new ConversationTurn(roster, { mode: "combat", actingCharacter: "Hero" }).plan.speakers, [])
})

test("speakers hear accepted public dialogue in order, never private intent or rationale", () => {
  const turn = new ConversationTurn(roster, { relevantCompanions: ["Kael", "Wick"], recentExchange: [{ speaker: "Hero", text: "Is it safe?" }] })
  assert.throws(() => turn.contextFor("Wick"), /next speaker/)
  turn.accept("Kael", "Let me go first.")
  const context = turn.contextFor("Wick")
  assert.deepEqual(context, [{ speaker: "Hero", text: "Is it safe?" }, { speaker: "Kael", text: "Let me go first." }])
  context[0].text = "altered"
  assert.equal(turn.contextFor("Wick")[0].text, "Is it safe?")
  turn.accept("Wick", "That rope looks cut.")
  assert.throws(() => turn.contextFor("Mira"), /next speaker/)
})

test("rendering preserves dialogue, orders the scene, and closes the turn without inventing a prompt", () => {
  const turn = new ConversationTurn(roster, { relevantCompanions: ["Kael", "Wick"] })
  turn.accept("Kael", "Let me go first.")
  turn.accept("Wick", "") // Silence is a valid contribution.
  const result = turn.render([
    { kind: "narration", text: "You reach the bridge." },
    { kind: "companion", speaker: "Kael" },
    { kind: "mechanics", text: "Perception: 16 — success.", sourceTool: "character_ability_check" },
    { kind: "narration", text: "Kael waits beside the first plank." },
  ])
  assert.match(result.markdown, /\*\*Kael:\*\* Let me go first\./)
  assert.match(result.markdown, /^You reach the bridge\./)
  assert.equal(
    result.markdown,
    [
      "You reach the bridge.",
      "**Kael:** Let me go first.",
      "> 🎲 *Perception: 16 — success.*",
      "Kael waits beside the first plank.",
    ].join("\n\n"),
  )
  assert.equal(result.awaitingPlayer, true)
  assert.doesNotMatch(result.markdown, /Wick:|What do you do|rationale|sourceTool|\*\*DM:\*\*|\*\*Roll:\*\*/)
  assert.throws(() => turn.contextFor("Kael"), /closed/)
})

test("renderer puts story first, places inline rolls right under their beat, and strips Harptos timestamps", () => {
  const turn = new ConversationTurn(roster, { relevantCompanions: ["Kael"] })
  turn.accept("Kael", "Keep your voice down.")
  const result = turn.render([
    {
      kind: "mechanics",
      text: "15 Uktar (The Rotting), 1492 DR — 07:50 (Morning, Autumn) | Milo Corvus Persuasion check: d20 11 + 3 = 14 vs DC 12 → success | Secret uncovered: Sixty-year reckoning cycle",
      sourceTool: "character_ability_check",
    },
    { kind: "narration", text: "The old woman leans closer to the iron-nailed door." },
    { kind: "companion", speaker: "Kael" },
    { kind: "prompt", text: "Do you press her about the burial rolls?" },
  ])
  assert.equal(
    result.markdown,
    [
      "The old woman leans closer to the iron-nailed door.",
      "> 🎲 *Milo Corvus Persuasion check: d20 11 + 3 = 14 vs DC 12 → success*  \n> 🗝️ *Secret uncovered: Sixty-year reckoning cycle*",
      "**Kael:** Keep your voice down.",
      "Do you press her about the burial rolls?",
    ].join("\n\n"),
  )
  assert.doesNotMatch(result.markdown, /15 Uktar|1492 DR|\*\*Roll:\*\*|\*\*DM:\*\*/)
})

test("renderer omits footer when mechanics only contained a timestamp", () => {
  const turn = new ConversationTurn(roster, {})
  const result = turn.render([
    { kind: "mechanics", text: "15 Uktar (The Rotting), 1492 DR — 07:50 (Morning, Autumn)", sourceTool: "advance_time" },
    { kind: "narration", text: "Fog curls along Parish Lane." },
  ])
  assert.equal(result.markdown, "Fog curls along Parish Lane.")
})

test("renderer strips AM/PM & weather timestamps, splits unspaced pipes, and preserves emphasis in DM narration", () => {
  const turn = new ConversationTurn(roster, {})
  const result = turn.render([
    {
      kind: "mechanics",
      text: "15 Uktar, 1492 DR — 7:50 AM · Thick fen fog|Kai Stealth: d20 15 + 5 = 20 vs DC 12 → success|Secret uncovered: The 1432 DR flood",
      sourceTool: "character_ability_check",
    },
    { kind: "narration", text: "The fog smells of *peat* and cold iron." },
  ])
  assert.equal(
    result.markdown,
    [
      "The fog smells of *peat* and cold iron.",
      "> 🎲 *Kai Stealth: d20 15 + 5 = 20 vs DC 12 → success*  \n> 🗝️ *Secret uncovered: The 1432 DR flood*",
    ].join("\n\n"),
  )
})

test("renderer rejects unfinished, invented, duplicate, reordered dialogue and a mid-scene prompt", () => {
  const turn = new ConversationTurn(roster, { relevantCompanions: ["Kael", "Wick"] })
  assert.throws(() => turn.render([{ kind: "narration", text: "Done." }]), /remaining speakers/)
  turn.accept("Kael", "First.")
  turn.accept("Wick", "Second.")
  for (const blocks of [
    [{ kind: "companion", speaker: "Hero" }],
    [{ kind: "companion", speaker: "Kael" }, { kind: "companion", speaker: "Kael" }],
    [{ kind: "companion", speaker: "Wick" }, { kind: "companion", speaker: "Kael" }],
    [{ kind: "prompt", text: "Your move?" }, { kind: "narration", text: "You cross." }],
  ]) assert.throws(() => turn.render(blocks))
})


test("public context is bounded and speaker labels escape markup without changing visible words", () => {
  const c = character("*Kael*")
  const recentExchange = Array.from({ length: 12 }, (_, i) => ({ speaker: "Hero", text: `Line ${i}` }))
  const turn = new ConversationTurn([c, roster[2]], { relevantCompanions: [c.name, "Wick"], recentExchange })
  turn.accept(c.name, "*Careful.*")
  assert.equal(turn.contextFor("Wick").length, 12)
  turn.accept("Wick", "")
  assert.equal(turn.render([{ kind: "companion", speaker: c.name }]).markdown, "**\\*Kael\\*:** \\*Careful.\\*")
})

test("speaker names match case-insensitively through accept and render", () => {
  const turn = new ConversationTurn(roster, { addressedTo: "kael" })
  turn.accept("kael", "On it.")
  const scene = turn.render([{ kind: "companion", speaker: "KAEL" }])
  assert.match(scene.markdown, /\*\*Kael:\*\* On it\./)
})

test("renderer scrubs enemy AC, exact HP, enemy attack/save modifiers, and DM parentheticals from mechanics footer while keeping party stats exact", () => {
  const turn = new ConversationTurn(roster, {})
  const res = turn.render([
    { kind: "narration", text: "Steel rings across the muddy track." },
    {
      kind: "mechanics",
      text: [
        "Hero attacks Braided Sellsword: d20 14 + 5 = 19 vs AC 16 → hit, 7 (1d6+3: [4] + 3) damage → Braided Sellsword: 4/11 HP, bloodied (not applied, DM's call: Braided Sellsword has \"from nonmagical weapons\")",
        "Braided Sellsword attacks Hero: d20 12 + 3 = 15 vs AC 16 → hit, 6 (1d6+1: [5] + 1) damage → Hero: 4/10 HP, bloodied (Blood Frenzy: advantage)",
        "Braided Sellsword wis save vs Kael's Sleep: d20 6 + 0 = 6 vs DC 13 → failure",
        "Hero dex save vs Ogre's Slam: d20 14 + 5 = 19 vs DC 13 → success, takes 6 (half) of 12 (2d6+4: [4, 4] + 4) → Hero: 4/10 HP, bloodied",
      ].join("\n"),
      sourceTool: "encounter_attack",
    },
  ])
  // Party attacker keeps d20+mod & dice, hides enemy AC, masks enemy HP, strips DM parenthetical
  assert.match(res.markdown, /Hero attacks Braided Sellsword: d20 14 \+ 5 = 19 → hit, 7 \(1d6\+3: \\\[4\\\] \+ 3\) damage → Braided Sellsword \(Bloodied\)/)
  assert.doesNotMatch(res.markdown, /vs AC 16/)
  assert.doesNotMatch(res.markdown, /4\/11/)
  assert.doesNotMatch(res.markdown, /DM's call|Blood Frenzy/)
  // Enemy attacker hides enemy d20+mod & weapon dice, keeps Hero's exact HP
  assert.match(res.markdown, /Braided Sellsword attacks Hero → hit, 6 damage → Hero: 4\/10 HP, bloodied/)
  assert.doesNotMatch(res.markdown, /d20 12 \+ 3/)
  assert.doesNotMatch(res.markdown, /1d6\+1/)
  // Enemy save hides enemy d20+mod and DC
  assert.match(res.markdown, /Braided Sellsword WIS save vs Kael's Sleep → failure/)
  assert.doesNotMatch(res.markdown, /d20 6 \+ 0/)
  // Party save keeps party d20+mod and exact HP, hides enemy DC and enemy damage formula
  assert.match(res.markdown, /Hero DEX save vs Ogre's Slam: d20 14 \+ 5 = 19 → success, takes 6 \(half\) → Hero: 4\/10 HP, bloodied/)
  assert.doesNotMatch(res.markdown, /vs DC 13/)
  assert.doesNotMatch(res.markdown, /2d6\+4/)
})
