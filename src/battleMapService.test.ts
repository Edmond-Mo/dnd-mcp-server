import "./testDataDir.js"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { Character } from "./character.js"
import { deleteCharacter, exists as characterExists, save as saveCharacter } from "./characterStore.js"
import { Encounter } from "./encounter.js"
import {
  buildBattleMapAppPayload,
  castSpell,
  changeCondition,
  encounterAttack,
  endTurn,
  generateEncounterMap,
  loadEncounterSnapshot,
  moveTokenInEncounter,
  saveEncounterSnapshot,
  startEncounter,
  syncEncounterCombatant,
  toggleConditionInEncounter,
  updateEncounterAoe,
  updateEncounterFog,
  updateEncounterMapObject,
} from "./encounterService.js"

function makeTestEncounter(): Encounter {
  return new Encounter([
    { name: "Aldric", hp: 28, maxHp: 28, ac: 16, initiative: 18, isPersistedCharacter: false, xp: 0, team: "party", sizeCategory: "Medium" },
    { name: "Goblin 1", hp: 7, maxHp: 7, ac: 15, initiative: 14, isPersistedCharacter: false, xp: 50, team: "enemies", monsterName: "Goblin", sizeCategory: "Small" },
    { name: "Ogre", hp: 59, maxHp: 59, ac: 11, initiative: 9, isPersistedCharacter: false, xp: 450, team: "enemies", monsterName: "Ogre", sizeCategory: "Large" },
  ])
}

describe("encounter battle-map service integration", () => {
  test("generateEncounterMap attaches map, auto-places combatants, and survives snapshot round-trip", () => {
    const enc = makeTestEncounter()
    const res = generateEncounterMap(enc, { kind: "dungeon", size: "small", seed: "crypt-test", fogEnabled: true })
    assert.equal(res.config.kind, "dungeon")
    assert.equal(res.config.widthCells, 20)
    assert.equal(res.config.heightCells, 15)
    assert.equal(Object.keys(res.placed).length, 3)
    assert.equal(enc.battleMap?.fog.enabled, true)
    assert.ok((enc.battleMap?.fog.revealed.length ?? 0) >= 1)

    // Snapshot persistence round-trip
    saveEncounterSnapshot(enc)
    const reloaded = loadEncounterSnapshot()
    assert.ok(reloaded)
    assert.deepEqual(reloaded.battleMap, enc.battleMap)
    assert.deepEqual(reloaded.combatantNamed("Ogre").position, enc.combatantNamed("Ogre").position)
    saveEncounterSnapshot(null)
  })

  test("moveTokenInEncounter computes feet moved, syncs zones on move and turn change, and feeds encounterAttack withinFiveFeet", () => {
    const enc = makeTestEncounter()
    generateEncounterMap(enc, { kind: "wilderness", size: "small", seed: "meadow" })
    // Place Aldric at (4,4), Goblin 1 adjacent at (5,4) (5 ft), Ogre far at (14,10) (>30 ft)
    moveTokenInEncounter(enc, "Aldric", 4, 4)
    moveTokenInEncounter(enc, "Goblin 1", 5, 4)
    const ogreMove = moveTokenInEncounter(enc, "Ogre", 14, 10)
    assert.equal(enc.combatantNamed("Goblin 1").zone, "melee")
    assert.equal(enc.combatantNamed("Ogre").zone, "far")
    assert.equal(ogreMove.distancesFt["Aldric"], 50)

    // Move Goblin 1 to (7, 4) -> 2 squares = 10 ft moved; now 15 ft from Aldric -> "near"
    const gobMove = moveTokenInEncounter(enc, "Goblin 1", 7, 4)
    assert.equal(gobMove.movedFt, 10)
    assert.equal(gobMove.distancesFt["Aldric"], 15)
    assert.equal(enc.combatantNamed("Goblin 1").zone, "near")

    // Advancing turn to Goblin 1 keeps Aldric at "near" (15 ft) and Ogre at "far"
    endTurn(enc)
    assert.equal(enc.getCurrentTurn().name, "Goblin 1")
    assert.equal(enc.combatantNamed("Aldric").zone, "near")

    // Put Aldric Prone and adjacent to Goblin 1 -> spatial <= 5 ft grants melee advantage on Prone automatically!
    enc.addCondition("Aldric", "Prone")
    moveTokenInEncounter(enc, "Goblin 1", 5, 4)
    const atk = encounterAttack(enc, { attacker: "Goblin 1", target: "Aldric", action: "Scimitar" })
    assert.ok(atk.attack)
    assert.equal(atk.attack.roll.mode, "advantage")
  })

  test("updateEncounterAoe, updateEncounterMapObject, updateEncounterFog, and buildBattleMapAppPayload work together", () => {
    const enc = makeTestEncounter()
    generateEncounterMap(enc, { kind: "cave", size: "small", seed: "cavern-aoe" })
    moveTokenInEncounter(enc, "Aldric", 2, 2)
    moveTokenInEncounter(enc, "Goblin 1", 10, 8)
    moveTokenInEncounter(enc, "Ogre", 12, 7)

    const aoeRes = updateEncounterAoe(enc, {
      id: "fireball-1",
      shape: "circle",
      label: "Fireball",
      x: 10.5,
      y: 8.5,
      sizeFt: 20,
    })
    assert.deepEqual(aoeRes.affected.sort(), ["Goblin 1", "Ogre"])

    const objRes = updateEncounterMapObject(enc, {
      id: "brazier-1",
      kind: "fire",
      label: "Brazier",
      x: 10,
      y: 8,
    })
    assert.equal(objRes.object?.kind, "fire")

    const fogRes = updateEncounterFog(enc, {
      enabled: true,
      reveal: { id: "entry", x: 0, y: 0, w: 6, h: 6 },
    })
    assert.equal(fogRes.fog.enabled, true)
    assert.equal(fogRes.fog.revealed.length, 1)

    const payload = buildBattleMapAppPayload(enc)
    assert.ok(payload.mapSvg?.startsWith("<svg "))
    assert.deepEqual(payload.aoeHits["fireball-1"]?.sort(), ["Goblin 1", "Ogre"])

    updateEncounterAoe(enc, { remove: true, id: "fireball-1" })
    assert.equal(enc.battleMap?.aoes.length, 0)

    updateEncounterMapObject(enc, { remove: true, id: "brazier-1" })
    assert.equal(enc.battleMap?.objects.length, 0)
  })

  test("clamps AoEs, map objects, and fog rects inside map boundaries", () => {
    const enc = makeTestEncounter()
    generateEncounterMap(enc, { kind: "dungeon", size: "small", seed: "bounds-test" }) // 20x15

    const aoe = updateEncounterAoe(enc, { id: "edge-aoe", shape: "circle", x: 99, y: -5, sizeFt: 15 })
    assert.equal(aoe.aoe?.x, 20)
    assert.equal(aoe.aoe?.y, 0)

    const obj = updateEncounterMapObject(enc, { id: "edge-obj", kind: "wall", x: 18, y: 13, widthCells: 10, heightCells: 10 })
    assert.equal(obj.object?.x, 18)
    assert.equal(obj.object?.y, 13)
    assert.equal(obj.object?.widthCells, 2)
    assert.equal(obj.object?.heightCells, 2)

    const fog = updateEncounterFog(enc, { enabled: true, reveal: { id: "edge-fog", x: 18, y: 13, w: 10, h: 10 } })
    const rect = fog.fog.revealed.find(r => r.id === "edge-fog")!
    assert.equal(rect.x + rect.w, 20)
    assert.equal(rect.y + rect.h, 15)
  })

  test("moveTokenInEncounter requires an active battle map and reports non-blocking wall/overlap warnings", () => {
    const enc = makeTestEncounter()
    assert.throws(() => moveTokenInEncounter(enc, "Aldric", 4, 4), /No battle map is active/)

    generateEncounterMap(enc, { kind: "dungeon", size: "small", seed: "wall-warn" })
    // Border cell (0, 0) is always wall/rock in generated dungeons
    const wallMove = moveTokenInEncounter(enc, "Aldric", 0, 0)
    assert.ok(wallMove.warnings?.includes("on wall/rock"))

    // Move Goblin 1 onto Aldric's exact cell -> overlapping warning
    const overlapMove = moveTokenInEncounter(enc, "Goblin 1", 0, 0)
    assert.ok(overlapMove.warnings?.includes("overlapping Aldric"))
  })

  test("generateEncounterMap with fogEnabled on an ad-hoc teamless fight reveals around the active combatant", () => {
    const teamless = new Encounter([
      { name: "Duelist A", hp: 20, maxHp: 20, ac: 15, initiative: 15, isPersistedCharacter: false, xp: 0 },
      { name: "Duelist B", hp: 20, maxHp: 20, ac: 15, initiative: 10, isPersistedCharacter: false, xp: 0 },
    ])
    const res = generateEncounterMap(teamless, { kind: "wilderness", size: "small", seed: "duel", fogEnabled: true })
    assert.equal(res.fog.enabled, true)
    assert.ok(res.fog.revealed.length >= 1, "expected fallback fog reveal around active combatant")
  })

  test("tracks named combat buffs/debuffs with round timers and syncs concentration & tempHpSource to Battle Map", () => {
    const heroName = "BattleBuffHero"
    const hero = new Character({
      name: heroName,
      abilityScores: { str: 10, dex: 14, con: 14, int: 10, wis: 16, cha: 10 },
      maxHP: 20,
      ac: 16,
      concentration: "Bless",
      tempHP: 5,
      tempHPSource: "Heroism",
    })
    saveCharacter(hero)
    try {
      const enc = startEncounter(null, [
        { name: heroName, modifier: 2, team: "party" },
        { name: "Goblin Scout", modifier: 2, hp: 7, maxHp: 7, ac: 13, team: "enemies" },
      ])

      const heroComb = enc.combatantNamed(heroName)
      assert.equal(heroComb.concentratingOn, "Bless")
      assert.equal(heroComb.tempHp, 5)
      assert.equal(heroComb.tempHpSource, "Heroism")

      // Add a known 5e buff, a known 5e debuff, and a custom effect with round timers
      changeCondition(enc, heroName, "bless", { add: true, roundsRemaining: 2 })
      changeCondition(enc, "Goblin Scout", "Vexed", { add: true, roundsRemaining: 1 })
      changeCondition(enc, "Goblin Scout", "Hag's Tether", { add: true, kind: "debuff", note: "Drains warmth each round" })

      const payload = buildBattleMapAppPayload(enc)
      const pHero = payload.encounter.combatants.find(c => c.name === heroName)!
      const pGoblin = payload.encounter.combatants.find(c => c.name === "Goblin Scout")!
      assert.equal(pHero.concentratingOn, "Bless")
      assert.equal(pHero.conditions?.[0].name, "Bless")
      assert.equal(pHero.conditions?.[0].kind, "buff")
      assert.equal(pHero.conditions?.[0].roundsRemaining, 2)
      assert.ok(pHero.conditions?.[0].note?.includes("+1d4"))
      assert.equal(pGoblin.conditions?.find(c => c.name === "Vexed")?.kind, "debuff")
      assert.equal(pGoblin.conditions?.find(c => c.name === "Hag's Tether")?.note, "Drains warmth each round")

      // UI toggle adds and removes buffs case-insensitively
      toggleConditionInEncounter(enc, "Goblin Scout", "bane")
      assert.ok(enc.combatantNamed("Goblin Scout").conditions?.some(c => c.name === "Bane" && c.kind === "debuff"))
      toggleConditionInEncounter(enc, "Goblin Scout", "BANE")
      assert.ok(!enc.combatantNamed("Goblin Scout").conditions?.some(c => c.name === "Bane"))

      // Ending concentration syncs cleanly to combatant
      hero.concentration = undefined
      saveCharacter(hero)
      syncEncounterCombatant(enc, hero)
      assert.equal(enc.combatantNamed(heroName).concentratingOn, undefined)
    } finally {
      if (characterExists(heroName)) deleteCharacter(heroName)
    }
  })

  test("accumulates split movement, records ghost trails and recent events, and fog-filters hidden foes", () => {
    const enc = new Encounter([
      { name: "Hero", hp: 20, maxHp: 20, ac: 15, initiative: 20, isPersistedCharacter: false, xp: 0, team: "party", speed: 30 },
      { name: "Sneaky Goblin", hp: 7, maxHp: 7, ac: 13, initiative: 10, isPersistedCharacter: false, xp: 50, team: "enemies", monsterName: "Goblin", speed: 30 },
    ])
    generateEncounterMap(enc, { kind: "dungeon", size: "small", seed: "trails-test", fogEnabled: true, autoPlace: false })
    // Place Hero in revealed area (2,2) and Sneaky Goblin in shrouded fog (18,13)
    moveTokenInEncounter(enc, "Hero", 2, 2)
    updateEncounterFog(enc, { enabled: true, reveal: { id: "start", x: 0, y: 0, w: 8, h: 8 } })
    moveTokenInEncounter(enc, "Sneaky Goblin", 18, 13)

    // Split movement on Hero's turn: 15 ft then 20 ft -> 35/30 ft triggers speed warning and chains ghost trail
    const m1 = moveTokenInEncounter(enc, "Hero", 5, 2)
    assert.equal(m1.movedFt, 15)
    assert.equal(m1.movementUsedFt, 15)
    assert.ok(!(m1.warnings ?? []).some(w => w.includes("exceeded speed")))

    const m2 = moveTokenInEncounter(enc, "Hero", 5, 6)
    assert.equal(m2.movedFt, 20)
    assert.equal(m2.movementUsedFt, 35)
    assert.ok((m2.warnings ?? []).some(w => w.includes("exceeded speed (35/30 ft")))

    // Hidden goblin moves inside unrevealed fog -> must NOT leak into player payload trails or events
    moveTokenInEncounter(enc, "Sneaky Goblin", 16, 12)
    const payload = buildBattleMapAppPayload(enc)
    assert.equal(payload.encounter.lastMoves.Hero.points.length, 3)
    assert.equal(payload.encounter.lastMoves.Hero.totalFt, 35)
    assert.equal(payload.encounter.lastMoves["Sneaky Goblin"], undefined)
    assert.ok(payload.encounter.recentEvents.some(e => e.actor === "Hero" && e.kind === "move"))
    assert.ok(!payload.encounter.recentEvents.some(e => e.actor === "Sneaky Goblin"))

    // Round-trip snapshot preserves lastMoves and recentEvents
    const restored = Encounter.fromJSON(JSON.parse(JSON.stringify(enc.toJSON())))
    assert.equal(restored.lastMoves?.Hero?.totalFt, 35)
    assert.ok((restored.recentEvents?.length ?? 0) >= 2)

    // Advancing turn resets Hero's turnState.movementUsedFt when their next turn comes back around
    endTurn(enc) // -> Sneaky Goblin
    endTurn(enc) // -> Hero (fresh turn)
    assert.equal(enc.combatantNamed("Hero").turnState?.movementUsedFt, undefined)
  })

  test("cast_spell auto-applies known buff spells (Shield of Faith) with AC bonus onto targets", () => {
    const casterName = "BuffClericTest"
    const allyName = "BuffRogueTest"
    const cleric = new Character({
      name: casterName,
      characterClass: "Cleric",
      level: 1,
      abilityScores: { str: 10, dex: 10, con: 12, int: 10, wis: 16, cha: 10 },
      maxHP: 9,
      ac: 16,
      spells: [{ name: "Shield of Faith", source: "class" }],
    })
    const rogue = new Character({
      name: allyName,
      characterClass: "Rogue",
      level: 1,
      abilityScores: { str: 10, dex: 16, con: 12, int: 10, wis: 10, cha: 10 },
      maxHP: 10,
      ac: 14,
    })
    saveCharacter(cleric)
    saveCharacter(rogue)
    try {
      const enc = startEncounter(null, [
        { name: casterName, modifier: 10, team: "party" },
        { name: allyName, modifier: 0, team: "party" },
      ])
      // Put caster on turn
      while (enc.getCurrentTurn().name !== casterName) enc.nextTurn()

      const res = castSpell(enc, { caster: casterName, spell: "Shield of Faith", targets: [allyName] })
      assert.match(res.line, /gains ▲ Shield of Faith \(\+2 AC\)/)
      assert.equal(enc.combatantNamed(casterName).concentratingOn, "Shield of Faith")
      assert.equal(enc.combatantNamed(allyName).ac, 16)
      assert.equal(enc.combatantNamed(allyName).conditions?.[0]?.name, "Shield of Faith")
      assert.equal(enc.combatantNamed(allyName).conditions?.[0]?.kind, "buff")
      assert.equal(enc.combatantNamed(allyName).conditions?.[0]?.acBonus, 2)

      // Removing the buff drops AC back to 14
      changeCondition(enc, allyName, "Shield of Faith", { add: false })
      assert.equal(enc.combatantNamed(allyName).ac, 14)
    } finally {
      if (characterExists(casterName)) deleteCharacter(casterName)
      if (characterExists(allyName)) deleteCharacter(allyName)
    }
  })
})
