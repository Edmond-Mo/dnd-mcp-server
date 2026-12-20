import "./testDataDir.js"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { addMcGuffinToCampaign, generateMcGuffin, mcguffinArc, mcguffinLine, mcguffinTables, recordPicks, rollArcMcGuffin, rollStrength, STRENGTHS, type McGuffin } from "./mcguffin.js"
import { Campaign, campaignBrief, isActiveThreat, questPull } from "./campaign.js"
import { advanceThreats } from "./threats.js"
import { fightChance, newClock } from "./encounterClock.js"
import { loadRecentPicks, saveRecentPicks } from "./recentPicks.js"
import type { Rng } from "./dice.js"

/** A small seeded random source, so every test sees the same rolls on every run. */
function seeded(seed: number): Rng {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}
/** d20 results in order (as rng values), then 0.5. */
const d20s = (...faces: number[]) => { const values = faces.map(f => (f - 0.5) / 20); return () => values.shift() ?? 0.5 }
const many = (level: number, count: number, options = {}) => Array.from({ length: count }, (_, i) => generateMcGuffin(level, options, seeded(i + 1)))

const t = mcguffinTables()

describe("rollStrength", () => {
  test("the tier's usual strength, one step up on 18+ (locked), one step down on 4 or less", () => {
    assert.deepEqual(rollStrength(2, d20s(10, 3)), { strength: "major", locked: false, unlimited: false })
    assert.deepEqual(rollStrength(2, d20s(3, 19)), { strength: "legendary", locked: true, unlimited: false })
    assert.deepEqual(rollStrength(2, d20s(2, 4)), { strength: "minor", locked: false, unlimited: false })
    assert.deepEqual(rollStrength(1, d20s(1, 1)), { strength: "minor", locked: false, unlimited: false }, "never below minor")
    assert.deepEqual(rollStrength(4, d20s(20, 1)), { strength: "mythic", locked: false, unlimited: false }, "one high die keeps the limit")
    assert.deepEqual(rollStrength(4, d20s(18, 19)), { strength: "mythic", locked: false, unlimited: true }, "both dice 18+ drop the limit")
  })

  test("advantage leans high: a step up is far likelier than a step down", () => {
    const rolls = Array.from({ length: 2000 }, (_, i) => rollStrength(2, seeded(i)))
    const up = rolls.filter(r => r.strength === "legendary").length
    const down = rolls.filter(r => r.strength === "minor").length
    assert.ok(up > down * 3, `up ${up}, down ${down}`)
  })
})

describe("generateMcGuffin", () => {
  const sample = many(7, 300)

  test("rejects a party level outside 1-20", () => {
    assert.throws(() => generateMcGuffin(0), /between 1 and 20/)
    assert.throws(() => generateMcGuffin(21), /between 1 and 20/)
  })

  test("the same rolls give the same MacGuffin", () => {
    assert.deepEqual(generateMcGuffin(7, {}, seeded(42)), generateMcGuffin(7, {}, seeded(42)))
  })

  test("every big power comes with a brake from a different group than its limit", () => {
    for (const m of sample) {
      assert.ok(t.brakes[m.brake.group].includes(m.brake.text))
      if (m.power.limit) assert.notEqual(m.brake.group, m.power.limit.group, JSON.stringify(m.power))
    }
  })

  test("powers are a spell or a written power at the rolled strength, and a power above the tier starts locked", () => {
    for (const m of sample) {
      const domain = t.powerDomains.find(d => d.domain === m.power.domain)!
      assert.deepEqual("spell" in m.power ? { spell: m.power.spell } : { text: (m.power as { text: string }).text }, domain[m.power.strength])
      assert.equal(m.power.locked, STRENGTHS.indexOf(m.power.strength) > m.tier - 1)
    }
  })

  test("the curse follows the power: minor with minor, major from legendary up", () => {
    for (const m of [...many(3, 300), ...many(15, 300)]) {
      const level = STRENGTHS.indexOf(m.power.strength)
      if (level === 0) assert.equal(m.curse.severity, "minor", m.curse.name)
      if (level >= 2) assert.equal(m.curse.severity, "major", m.curse.name)
    }
  })

  test("one object's legends are all different kinds of story", () => {
    for (const m of sample) assert.equal(new Set(m.legends.map(l => l.distortion)).size, m.legends.length)
  })

  test("a tier 1 party never rolls world- or planar-scale stakes", () => {
    for (const m of many(2, 300)) assert.equal(m.purpose.minTier, 1, m.purpose.name)
  })

  test("3-4 different seekers, and every legend is spread by one of them", () => {
    for (const m of sample) {
      assert.ok(m.seekers.length === 3 || m.seekers.length === 4)
      assert.equal(new Set(m.seekers.map(s => s.name)).size, m.seekers.length)
      assert.ok(m.legends.length === 2 || m.legends.length === 3)
      for (const l of m.legends) assert.ok(m.seekers.some(s => s.name === l.spreadBy))
    }
  })

  test("a legend that rolled true is never noted as wrong", () => {
    const tall = new Set(t.distortions.map(d => d.means))
    for (const m of sample) for (const l of m.legends) assert.equal(tall.has(l.means), l.truth !== "true", JSON.stringify(l))
  })

  test("each hidden truth has three different clues, and facet DCs follow the tier", () => {
    for (const m of sample) {
      for (const clues of Object.values(m.clues)) assert.equal(new Set(clues).size, 3)
      assert.deepEqual(m.facets.map(f => f.dc), t.facets.map(f => f.dcByTier[m.tier - 1]))
      assert.equal(m.curse.dc, t.curseDCByTier[m.tier - 1])
    }
  })

  test("a campaign tone keeps every mood-tagged pick inside its moods", () => {
    const moods = new Set(t.moodsByTone["cosmic-horror"])
    for (const m of many(9, 200, { tone: "cosmic-horror" })) {
      if (m.object.source === "table") assert.ok(moods.has(t.forms.find(f => f.form === m.object.form)!.mood))
      for (const s of m.seekers) assert.ok(moods.has(t.seekers.find(r => r.name === s.name)!.mood))
      assert.ok(moods.has(t.twists.find(w => w.name === m.twist.name)!.mood))
      assert.ok(moods.has(t.powerDomains.find(d => d.domain === m.power.domain)!.mood))
    }
  })

  test("twist rules apply: pieces, sentience, a believed-only curse, and a villain who can be right", () => {
    const by = (name: string) => many(9, 2000).filter(m => m.twist.name === name)
    for (const m of by("Split in pieces")) assert.equal(m.pieces, 3)
    for (const m of by("Sentient and opinionated")) assert.equal(m.sentient, true)
    for (const m of by("Nothing special")) assert.equal(m.curse.believedOnly, true)
    for (const m of by("The villain is right")) assert.ok(m.seekers.some(s => s.goal === "destroy" || s.goal === "hide"))
    assert.ok(by("Split in pieces").length > 0 && by("The villain is right").length > 0, "the sample reached both twists")
  })

  test("homebrew artifacts are the object about 1 time in 6, and never when there are none", () => {
    assert.ok(sample.every(m => m.object.source === "table"))
    const withArtifacts = many(9, 1200, { artifacts: ["Crown of Lies", "Ruinstone"] })
    const share = withArtifacts.filter((m: McGuffin) => m.object.source === "artifact").length / withArtifacts.length
    assert.ok(share > 0.12 && share < 0.22, `artifact share ${share}`)
  })

  test("about 15% are sentient, the sentient twist included", () => {
    const all = many(9, 2000)
    const share = all.filter(m => m.sentient).length / all.length
    assert.ok(share > 0.11 && share < 0.19, `sentience share ${share}`)
  })
})

describe("sentience and growth", () => {
  const sample = many(9, 600)

  test("a sentient object has an SRD persona; others have none", () => {
    for (const m of sample) {
      assert.equal(m.sentience !== undefined, m.sentient)
      if (!m.sentience) continue
      for (const score of [m.sentience.int, m.sentience.wis, m.sentience.cha]) assert.ok(score >= 3 && score <= 18)
      assert.equal(m.sentience.conflictDC, 12 + Math.floor((m.sentience.cha - 10) / 2))
      assert.ok(t.sentience.alignment.some(([, a]) => a === m.sentience!.alignment))
      assert.equal(m.sentience.demands.length, 4)
    }
    assert.ok(sample.some(m => m.sentience), "the sample reached a sentient object")
  })

  test("each stage costs a new curse: a minor one on waking, a major one at the peak", () => {
    for (const m of sample) {
      const { awakened, exalted } = m.growth
      assert.equal(awakened.costs.severity, "minor")
      assert.equal(exalted.costs.severity, "major")
      assert.equal(new Set([m.curse.name, awakened.costs.name, exalted.costs.name]).size, 3)
    }
  })

  test("a locked power sleeps at the tier's strength and wakes in full; a mythic one loses its limit at the peak", () => {
    for (const m of sample.filter(m => m.object.source === "table")) {
      const domain = t.powerDomains.find(d => d.domain === m.power.domain)!
      const index = STRENGTHS.indexOf(m.power.strength)
      const text = (cell: { spell: string } | { text: string }) => ("spell" in cell ? `casts ${cell.spell}` : cell.text)
      if (m.power.locked) {
        assert.ok(m.growth.now.includes(text(domain[STRENGTHS[index - 1]])), m.growth.now)
        assert.ok(m.growth.awakened.gains.includes(text(domain[m.power.strength])))
      }
      assert.ok(m.growth.exalted.gains.includes(index < 3 ? text(domain[STRENGTHS[index + 1]]) : "limit falls away"))
    }
  })

  test("waking follows the bearer's level or the quest; at tier 4 only the quest", () => {
    assert.match(generateMcGuffin(3, {}, seeded(1)).growth.awakened.when, /level 5, or the quest reaches escalation stage 3/)
    assert.doesNotMatch(generateMcGuffin(18, {}, seeded(1)).growth.exalted.when, /level/)
  })

  test("an artifact keeps its own powers, dormant below tier 4", () => {
    const pick = (level: number) => many(level, 300, { artifacts: ["Crown of Lies"] }).find(m => m.object.source === "artifact")!
    const low = pick(6)
    assert.equal(low.power.domain, "Its own powers")
    assert.equal(low.power.locked, true)
    assert.equal(low.curse.severity, "major")
    assert.match(low.growth.awakened.gains, /described powers/)
    assert.equal(pick(18).power.locked, false)
  })
})

describe("putting a MacGuffin into a campaign", () => {
  const fresh = () => new Campaign({ name: "Test" })
  const m = generateMcGuffin(7, {}, seeded(7))

  test("the arc is an active, escalating quest led by the first seeker to move, with its truths as secrets", () => {
    const arc = mcguffinArc(m, "The thing")
    assert.equal(arc.quest.status, "active")
    assert.equal(arc.quest.escalationStages!.length, m.seekers.length + 1)
    assert.equal(arc.quest.villain, m.seekers[0].name)
    m.seekers.forEach((s, i) => assert.ok(arc.quest.escalationStages![i + 1].startsWith(s.name), "stages follow the seekers' order"))
    assert.equal(arc.quest.kind, "mcguffin")
    assert.deepEqual(arc.quest.levelRange, [6, 10], "the stages are spread from the level it was rolled at")
    assert.doesNotMatch(arc.quest.notes, /clock/)
    assert.ok(isActiveThreat(arc.quest), "encounter_check story threads can advance it")
    assert.equal(arc.secrets.length, 4)
    for (const secret of arc.secrets) assert.equal(secret.split("Clues: ")[1].split("; ").length, 3, secret)
    assert.deepEqual(arc.locations.map(l => l.name), [m.location.name])
    assert.ok(arc.locations[0].description.startsWith(m.location.place) && arc.locations[0].notes!.includes(m.location.complication))
    assert.match(arc.quest.notes, /Growth: dormant now/)
  })

  test("the awakening and the exalting ride on stage 3 and the last stage, with their new curses", () => {
    const stages = mcguffinArc(m, "The thing").quest.escalationStages!
    assert.ok(stages[2].includes(`The thing awakens: ${m.growth.awakened.gains} New curse: ${m.growth.awakened.costs.name}`), stages[2])
    assert.ok(stages.at(-1)!.includes(`The thing is exalted: ${m.growth.exalted.gains} New curse: ${m.growth.exalted.costs.name}`), stages.at(-1))
    for (const s of [stages[0], stages[1], ...stages.slice(3, -1)]) assert.doesNotMatch(s, /awakens|exalted/)
    assert.equal(mcguffinArc(generateMcGuffin(2, {}, seeded(1)), "X").quest.levelRange!.join("-"), "1-5")
    assert.equal(mcguffinArc(generateMcGuffin(1, {}, seeded(1)), "X").quest.levelRange!.join("-"), "1-4", "never below level 1")
    assert.equal(mcguffinArc(generateMcGuffin(18, {}, seeded(1)), "X").quest.levelRange!.join("-"), "17-20")
  })

  test("new seekers' motives are plain words, with no goal prefix; they're wary, with the role in the description", () => {
    const arc = mcguffinArc(m, "The thing")
    for (const npc of arc.npcs) {
      const motive = m.seekers.find(s => s.name === npc.name)!.motive
      assert.equal(npc.motive, `${motive.charAt(0).toUpperCase()}${motive.slice(1)}.`)
      assert.equal(npc.disposition, "wary")
      assert.match(npc.description, /Seeks The thing\.$/)
    }
  })

  test("a seeker's verb agrees with its name", () => {
    for (const x of many(7, 40)) {
      const stages = mcguffinArc(x, "X").quest.escalationStages!
      x.seekers.forEach((s, i) => assert.ok(stages[i + 1].startsWith(`${s.name} ${s.plural ? "move " : "moves "}`), stages[i + 1]))
    }
  })

  test("a MacGuffin rolled at level 5 advances at level 5", () => {
    const campaign = fresh()
    addMcGuffinToCampaign(campaign, generateMcGuffin(5, {}, seeded(5)), () => 0.9)
    const rng = seeded(11)
    const kinds = Array.from({ length: 40 }, () => advanceThreats(campaign, [5], rng)?.kind)
    assert.ok(kinds.includes("escalation"), kinds.join(","))
  })

  test("the player's line shows the object, never a secret or how a legend is wrong", () => {
    const line = mcguffinLine(m)
    const hidden = [m.purpose.truth, m.twist.reveal, m.curse.effect, m.ending.method, ...m.legends.map(l => l.text)]
    for (const text of hidden) assert.ok(!line.includes(text), text)
    assert.ok(m.object.source === "table" && line.includes(m.object.form))
  })

  test("rolled twice, the same object gets a second quest name instead of an error", () => {
    const campaign = fresh()
    const first = addMcGuffinToCampaign(campaign, m, () => 0.9)
    const second = addMcGuffinToCampaign(campaign, m, () => 0.9)
    assert.equal(second.quest, `${first.quest} (2)`)
    assert.equal(campaign.secrets.length, 8)
    assert.ok(campaign.log.at(-1)!.text.startsWith("MacGuffin rolled"))
  })

  test("a known NPC can be cast as a seeker: no duplicate NPC, and legends follow the new name", () => {
    const campaign = fresh()
    campaign.addNPC({ name: "Mara Venn", description: "A harbourmaster.", disposition: "wary" })
    const { mcguffin } = addMcGuffinToCampaign(campaign, m, () => 0)
    assert.equal(mcguffin.seekers[0].name, "Mara Venn")
    assert.equal(mcguffin.seekers[0].known, true)
    assert.equal(campaign.npcs.filter(n => n.name === "Mara Venn").length, 1)
    for (const l of mcguffin.legends) assert.ok(mcguffin.seekers.some(s => s.name === l.spreadBy))
    assert.equal(campaign.npcs.length, 1 + mcguffin.seekers.filter(s => !s.known).length)
    const object = m.object.source === "table" ? m.object.form.replace(/^an? /i, "the ") : m.object.name
    assert.match(campaign.npcs[0].motive!, new RegExp(`^Also wants ${object.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} -- to [a-z]`))
    assert.ok(!campaign.npcs[0].motive!.includes(m.seekers[0].motive), "the row's own backstory isn't pinned on a known NPC")
    assert.equal(campaign.quests[0].partOf, undefined, "no villain cast, no parent quest")
  })

  test("a cast seeker's want is added to the motive it already had", () => {
    const campaign = fresh()
    campaign.addNPC({ name: "Mara Venn", description: "A harbourmaster.", disposition: "wary", motive: "Keep the docks running." })
    addMcGuffinToCampaign(campaign, m, () => 0)
    assert.match(campaign.npcs[0].motive!, /^Keep the docks running\. Also wants /)
    assert.doesNotMatch(campaign.npcs[0].motive!, /\b(possess|destroy|use|sell|hide|study):/)
  })

  test("an NPC already seeking another active MacGuffin isn't cast again", () => {
    const campaign = fresh()
    campaign.addNPC({ name: "Mara Venn", description: "A harbourmaster.", disposition: "wary" })
    addMcGuffinToCampaign(campaign, m, () => 0)
    const motive = campaign.npcs[0].motive
    const second = addMcGuffinToCampaign(campaign, generateMcGuffin(7, {}, seeded(8)), () => 0)
    assert.ok(second.mcguffin.seekers.every(s => s.name !== "Mara Venn"))
    assert.equal(campaign.npcs[0].motive, motive, "no second want stacked on")
  })

  test("friendly and defeated NPCs are never cast", () => {
    const campaign = fresh()
    campaign.addNPC({ name: "Ilse Varrow", description: "A sergeant.", disposition: "Friendly; travels with the party" })
    campaign.addNPC({ name: "Old Tam", description: "A fence.", disposition: "Loyal to the party" })
    campaign.addNPC({ name: "Brother Ash", description: "A cultist.", disposition: "hostile", lastSeen: "Slain at the ford" })
    campaign.addNPC({ name: "Gerrit", description: "A rival.", disposition: "unfriendly" })
    const { mcguffin } = addMcGuffinToCampaign(campaign, m, () => 0)
    assert.deepEqual(mcguffin.seekers.filter(s => s.known).map(s => s.name), ["Gerrit"], "unfriendly is not friendly")
    assert.equal(campaign.npcs.find(n => n.name === "Ilse Varrow")!.motive, undefined)
  })

  test("the active villain and its lieutenants are cast three times as often, and tie the quest to the villain's", () => {
    const withVillain = () => {
      const campaign = fresh()
      campaign.addQuest({ name: "Blood Money", status: "active", notes: "", villain: "Ashkar Vell", kind: "villain", escalationStages: ["a", "b"], escalationStage: 1 })
      for (const name of ["Ashkar Vell", "Silas Crook", "Bystander"]) campaign.addNPC({ name, description: "", disposition: "wary" })
      return campaign
    }
    let circle = 0, bystander = 0
    for (let i = 0; i < 600; i++) {
      const rng = seeded(i)
      const rolls = [0, rng()] // the first seeker is always cast; then the weighted pick
      const picked = addMcGuffinToCampaign(withVillain(), m, () => rolls.shift() ?? 0.9).mcguffin.seekers[0].name
      if (picked === "Bystander") bystander++
      else circle++
    }
    assert.ok(circle > bystander * 4.5 && circle < bystander * 8, `circle ${circle}, bystander ${bystander}`)

    const campaign = withVillain()
    const { quest } = addMcGuffinToCampaign(campaign, m, () => 0)
    assert.equal(campaign.quests.find(q => q.name === quest)!.partOf, "Blood Money")
    assert.equal(campaign.quests.find(q => q.name === quest)!.kind, "mcguffin")
  })
})

describe("pull, progress and recent picks", () => {
  const sample = many(9, 300)

  test("the quest draws trouble exactly when the brake or a real curse is a pull", () => {
    for (const m of sample) {
      const pulls = m.brake.group === "pull" || (m.curse.kind === "pull" && !m.curse.believedOnly)
      assert.equal(mcguffinArc(m, "X").quest.pull !== undefined, pulls)
    }
  })

  test("active pulling quests raise the fight chance, 2 in 20 each, but never during a lull", () => {
    const campaign = new Campaign({ name: "Pull" })
    campaign.addQuest({ name: "A", status: "active", notes: "", pull: "It hums." })
    campaign.addQuest({ name: "B", status: "completed", notes: "", pull: "It glows." })
    campaign.addQuest({ name: "C", status: "active", notes: "" })
    assert.equal(questPull(campaign), 2)
    const clock = newClock()
    assert.equal(fightChance(clock, questPull(campaign)), fightChance(clock) + 2)
    assert.equal(fightChance({ ...clock, lull: 1 }, 6), 0)
    assert.equal(campaignBrief(campaign, []).encounterClock.nextFightChance, `${fightChance(clock) + 2}/20`)
  })

  test("a MacGuffin quest can't end decisively until its milestones are marked", () => {
    const campaign = new Campaign({ name: "Progress" })
    const { quest } = addMcGuffinToCampaign(campaign, generateMcGuffin(7, {}, seeded(3)), () => 0.9)
    const needed = t.progressNeededByTier[1]
    assert.deepEqual(campaign.quests[0].progress, { marked: 0, needed })
    assert.throws(() => campaign.updateQuest(quest, { status: "completed" }), /0 of 4 milestones/)
    assert.throws(() => campaign.updateQuest(quest, { status: "failed" }), /can't end decisively/)
    for (let i = 0; i < needed + 2; i++) campaign.markMilestone(quest)
    assert.equal(campaign.quests[0].progress!.marked, needed, "never past needed")
    assert.equal(campaign.updateQuest(quest, { status: "completed" }).status, "completed")
    campaign.addQuest({ name: "Plain", status: "active", notes: "" })
    assert.equal(campaign.updateQuest("Plain", { status: "failed" }).status, "failed", "quests without a track are unaffected")
    assert.throws(() => campaign.markMilestone("Plain"), /no progress track/)
  })

  test("recently used one-use rows are skipped while others are left", () => {
    const allButOne = t.forms.slice(1).map(f => f.form)
    for (let i = 0; i < 20; i++) {
      const m = generateMcGuffin(7, { recent: { forms: allButOne } }, seeded(i))
      assert.equal(m.object.source === "table" && m.object.form, t.forms[0].form)
    }
    const everyForm = t.forms.map(f => f.form)
    assert.doesNotThrow(() => generateMcGuffin(7, { recent: { forms: everyForm } }, seeded(1)), "with none left, any row is fine")
  })

  test("recorded picks keep only the last few of each column, and survive a save", () => {
    let recent = {}
    for (let i = 0; i < 12; i++) recent = recordPicks(recent, generateMcGuffin(7, {}, seeded(i)))
    for (const picks of Object.values(recent) as string[][]) assert.ok(picks.length <= t.recentMemory)
    saveRecentPicks(recent)
    assert.deepEqual(loadRecentPicks(), recent)
  })
})

describe("seekers the campaign already knows", () => {
  test("a seeker row the campaign has an NPC of (maybe a dead one) isn't rolled again while others are left", () => {
    const all = mcguffinTables().seekers.map(s => s.name)
    for (let i = 0; i < 20; i++) {
      const rolled = generateMcGuffin(5, { npcNames: all.slice(0, 15) }, seeded(i))
      assert.ok(rolled.seekers.every(s => !all.slice(0, 15).includes(s.name)), rolled.seekers.map(s => s.name).join(", "))
    }
    // Fewer new rows than seekers: every row is fair game again, so the count holds.
    assert.ok(generateMcGuffin(5, { npcNames: all.slice(1) }, seeded(1)).seekers.length >= 3)
  })
})

describe("a MacGuffin rolled when an arc is created", () => {
  test("seeded starts get one at about the campaign's chance, partOf the villain's quest, in the same write", async () => {
    const { startCampaign } = await import("./campaignStore.js")
    let got = 0
    for (let i = 0; i < 40; i++) {
      const { campaign, mcguffin, picks } = startCampaign(`Arc ${i}`, "blackthorns-secret", undefined, seeded(100 + i), {}, undefined, 0.5)
      assert.equal(mcguffin!.chance, 0.5)
      if (!mcguffin!.rolled) continue
      got++
      const quest = campaign.quests.find(q => q.name === mcguffin!.quest)!
      assert.equal(quest.kind, "mcguffin")
      assert.equal(quest.partOf, campaign.quests[0].name)
      assert.ok(picks.some(p => p.table.startsWith("mcguffin.")))
    }
    assert.ok(got >= 10 && got <= 30, `${got} of 40`)
    assert.equal(startCampaign("Never", "blackthorns-secret", undefined, seeded(1), {}, undefined, 0).mcguffin!.rolled, false)
  })

  test("an arc while a MacGuffin is still open rolls nothing, so it is never a reroll", () => {
    const campaign = new Campaign({ name: "Open One", mcguffinChance: 1 })
    campaign.addQuest({ name: "Villain", status: "active", notes: "n" })
    const first = rollArcMcGuffin(campaign, "Villain", 3, {}, seeded(2))
    assert.equal(first.rolled, true)
    const second = rollArcMcGuffin(campaign, "Villain", 3, {}, seeded(3))
    assert.deepEqual([second.rolled, second.open], [false, first.quest])
    const open = campaign.quests.find(q => q.name === first.quest)!
    while (open.progress!.marked < open.progress!.needed) campaign.markMilestone(open.name)
    campaign.updateQuest(open.name, { status: "failed" })
    assert.equal(rollArcMcGuffin(campaign, "Villain", 3, {}, seeded(4)).rolled, true)
  })
})

describe("seekers cast from a calamity's campaign", () => {
  test("a calamity villain is never cast as a seeker, though anyone else unfriendly may be", async () => {
    const { castExistingSeekers } = await import("./mcguffin.js")
    const { loadCampaignSeed } = await import("./campaignSeed.js")
    const campaign = new Campaign({ name: "Karth", ...loadCampaignSeed("silence-from-karth-molun") })
    const calamity = campaign.quests[0].villain!
    assert.ok(campaign.npcs.some(n => n.name === calamity), "the calamity has an NPC record")
    campaign.addNPC({ name: "Greedy Foreman", description: "d", disposition: "wary" })
    const cast = new Set<string>()
    for (let i = 0; i < 60; i++) {
      const m = castExistingSeekers(generateMcGuffin(5, {}, seeded(i)), campaign.npcs, campaign.quests, seeded(1000 + i))
      m.seekers.filter(s => s.known).forEach(s => cast.add(s.name))
    }
    assert.ok(!cast.has(calamity), `${calamity} was cast as a seeker`)
    assert.ok(cast.has("Greedy Foreman"))
  })
})
