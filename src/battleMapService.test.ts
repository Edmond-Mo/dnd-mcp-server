import "./testDataDir.js"
import { describe, test } from "node:test"
import assert from "node:assert/strict"
import { Character } from "./character.js"
import { deleteCharacter, exists as characterExists, save as saveCharacter } from "./characterStore.js"
import { Encounter } from "./encounter.js"
import {
  applyDamage,
  applyEncounterDamage,
  assertNotInEncounter,
  buildBattleMapAppPayload,
  castSpell,
  changeCondition,
  clearLastEncounterRecap,
  clearSustainedSpellEffect,
  combatantWoundState,
  encounterAttack,
  endTurn,
  expireTemporaryEffects,
  formatKnownAc,
  generateEncounterMap,
  lastEncounterRecapFile,
  loadEncounterSnapshot,
  loadLastEncounterRecap,
  moveTokenInEncounter,
  revealCombatantIntel,
  saveEncounterSnapshot,
  saveLastEncounterRecap,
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
    assert.ok((enc.battleMap?.fog.explored?.length ?? 0) >= 1)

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
    assert.ok((res.fog.explored?.length ?? 0) >= 1, "expected fallback fog reveal around active combatant")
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
      level: 2,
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

      // Concentration cascade & post-combat expiry:
      // Cast Shield of Faith again, then clear caster's concentration -> ally loses Shield of Faith automatically
      castSpell(enc, { caster: casterName, spell: "Shield of Faith", targets: [allyName], dmOverride: "test recasting" })
      assert.equal(enc.combatantNamed(allyName).ac, 16)
      const cleared = clearSustainedSpellEffect(casterName, "Shield of Faith", { encounter: enc, partyMembers: [casterName, allyName] })
      assert.ok(cleared.some(s => s.includes(allyName)))
      assert.equal(enc.combatantNamed(allyName).ac, 14)

      // Post-combat expiry (<= 10 min) clears Shield of Faith & combat concentration while preserving 8h Mage Armor
      castSpell(enc, { caster: casterName, spell: "Shield of Faith", targets: [allyName], dmOverride: "test post-combat" })
      changeCondition(enc, allyName, "Mage Armor", { add: true })
      const expCombat = expireTemporaryEffects({ maxDurationMinutes: 10, endCombat: true, partyMembers: [casterName, allyName] })
      assert.ok(expCombat.some(s => s.includes("Shield of Faith")))
      assert.ok(!expCombat.some(s => s.includes("Mage Armor")))
      // 8-hour expiry (long rest / 8h travel) clears Mage Armor too
      const expLong = expireTemporaryEffects({ maxDurationMinutes: 480, partyMembers: [casterName, allyName] })
      assert.ok(expLong.some(s => s.includes("Mage Armor")))
    } finally {
      if (characterExists(casterName)) deleteCharacter(casterName)
      if (characterExists(allyName)) deleteCharacter(allyName)
    }
  })

  test("immersive tabletop mode masks enemy exact HP/AC, surfaces observable gear, tracks combat discovery, and supports Study reveals", () => {
    const heroName = "ImmersiveScoutHero"
    const hero = new Character({
      name: heroName,
      characterClass: "Fighter",
      level: 1,
      abilityScores: { str: 16, dex: 14, con: 14, int: 12, wis: 10, cha: 10 },
      maxHP: 12,
      ac: 16,
      inventory: [
        { name: "Chain Mail", equipped: true, slot: "armor" },
        { name: "Longsword", equipped: true, slot: "weapon" },
      ],
    })
    saveCharacter(hero)
    try {
      const enc = startEncounter(null, [
        { name: heroName, modifier: 5, team: "party" },
        { name: "Braided Sellsword", modifier: 1, monster: "Guard", team: "enemies", visibleGear: ["Frayed green cloak"] },
        { name: "Bone Archer", modifier: 1, monster: "Skeleton", team: "enemies" },
        { name: "Fen Hound", modifier: 1, monster: "Wolf", team: "enemies" },
        { name: "Hooded Arcanist", modifier: 1, monster: "Mage", team: "enemies" },
      ])
      generateEncounterMap(enc, { kind: "wilderness", size: "small", seed: "intel-test", fogEnabled: false })

      const initial = buildBattleMapAppPayload(enc)
      const pHero = initial.encounter.combatants.find(c => c.name === heroName) as any
      const pGuard = initial.encounter.combatants.find(c => c.name === "Braided Sellsword") as any
      const pSkel = initial.encounter.combatants.find(c => c.name === "Bone Archer") as any
      const pWolf = initial.encounter.combatants.find(c => c.name === "Fen Hound") as any
      const pMage = initial.encounter.combatants.find(c => c.name === "Hooded Arcanist") as any

      // Party keeps exact HP/AC/speed + equipped gear
      assert.equal(pHero.isParty, true)
      assert.equal(pHero.hp, 12)
      assert.equal(pHero.maxHp, 12)
      assert.equal(pHero.ac, 16)
      assert.deepEqual(pHero.playerIntel.visibleArmor, ["Chain Mail"])
      assert.deepEqual(pHero.playerIntel.visibleWeapons, ["Longsword"])

      // Enemies mask exact HP, maxHp, ac, xp, monsterName, speed
      assert.equal(pGuard.isParty, false)
      assert.equal(pGuard.hp, undefined)
      assert.equal(pGuard.maxHp, undefined)
      assert.equal(pGuard.ac, undefined)
      assert.equal(pGuard.xp, undefined)
      assert.equal(pGuard.monsterName, undefined)
      assert.equal(pGuard.speed, undefined)
      assert.equal(pGuard.woundState, "Healthy")
      assert.equal(pGuard.acDisplay, "?")
      assert.equal(pGuard.exactAcKnown, false)

      // Observable sight-line info: size, creatureType, armor, manufactured weapons (no natural attacks or Mage Armor spoiled)
      assert.equal(pGuard.playerIntel.creatureType, "Humanoid")
      assert.deepEqual(pGuard.playerIntel.visibleArmor, ["Chain Shirt", "Shield"])
      assert.deepEqual(pGuard.playerIntel.visibleWeapons, ["Spear"])
      assert.deepEqual(pGuard.playerIntel.visibleGear, ["Frayed green cloak"])

      assert.equal(pWolf.playerIntel.creatureType, "Beast")
      assert.deepEqual(pWolf.playerIntel.visibleArmor, ["Natural armor"])
      assert.deepEqual(pWolf.playerIntel.visibleWeapons, []) // Bite is natural, not carried gear

      assert.deepEqual(pMage.playerIntel.visibleArmor, ["Unarmored"]) // Does NOT spoil Mage Armor
      assert.deepEqual(pMage.playerIntel.visibleWeapons, ["Dagger"])

      assert.equal(pSkel.playerIntel.creatureType, "Undead")
      assert.deepEqual(pSkel.playerIntel.visibleWeapons, ["Shortsword", "Shortbow"])

      // Qualitative wound tiers + observed damage vulnerability/immunity
      applyEncounterDamage(enc, "Bone Archer", 2, { damageType: "bludgeoning" }) // Skeleton (13 HP) vulnerable -> 4 dmg (9/13 = Wounded)
      applyEncounterDamage(enc, "Bone Archer", 5, { damageType: "poison" }) // Immune -> 0 dmg
      const afterDmg = buildBattleMapAppPayload(enc)
      const pSkel2 = afterDmg.encounter.combatants.find(c => c.name === "Bone Archer") as any
      assert.equal(pSkel2.woundState, "Wounded")
      assert.deepEqual(pSkel2.playerIntel.observedVulnerabilities, ["bludgeoning"])
      assert.deepEqual(pSkel2.playerIntel.observedImmunities, ["poison"])

      // Wound state thresholds helper
      assert.equal(combatantWoundState({ hp: 10, maxHp: 10 }), "Healthy")
      assert.equal(combatantWoundState({ hp: 8, maxHp: 10 }), "Wounded")
      assert.equal(combatantWoundState({ hp: 5, maxHp: 10 }), "Bloodied")
      assert.equal(combatantWoundState({ hp: 2, maxHp: 10 }), "Critical")
      assert.equal(combatantWoundState({ hp: 0, maxHp: 10 }), "Down")

      // Enemy action witnessed in combat + AC deduction brackets
      encounterAttack(enc, { attacker: "Braided Sellsword", target: heroName, action: "Spear" })
      const guard = enc.combatantNamed("Braided Sellsword")
      assert.deepEqual(guard.intel?.observedActions, ["Spear"])
      guard.intel = { ...guard.intel, knownAcMin: 14, knownAcMax: 16 }
      assert.deepEqual(formatKnownAc(guard), { acDisplay: "14–16", exactAcKnown: false })
      guard.intel = { ...guard.intel, knownAcMin: 16, knownAcMax: 16 }
      assert.deepEqual(formatKnownAc(guard), { acDisplay: "16", exactAcKnown: true })

      // Recent events mask enemy exact HP "(X/Y)" -> "(Wounded)" while keeping party exact HP
      enc.recordEvent({ actor: heroName, target: "Braided Sellsword", kind: "attack", summary: "hit Braided Sellsword for 5 (6/11)" })
      enc.recordEvent({ actor: "Braided Sellsword", target: heroName, kind: "attack", summary: `hit ${heroName} for 4 (8/12)` })
      const evPayload = buildBattleMapAppPayload(enc)
      const enemyEv = evPayload.encounter.recentEvents.find(e => e.target === "Braided Sellsword" && e.summary.includes("for 5"))!
      const heroEv = evPayload.encounter.recentEvents.find(e => e.target === heroName && e.summary.includes("for 4"))!
      assert.equal(enemyEv.summary, "hit Braided Sellsword for 5 (Wounded)")
      assert.equal(heroEv.summary, `hit ${heroName} for 4 (8/12)`)

      // Study action reveal via revealCombatantIntel unlocks exact AC, speed, defenses, traits, and notes
      const vBefore = enc.version
      const study = revealCombatantIntel(enc, {
        name: "Fen Hound",
        exactAc: true,
        exactSpeed: true,
        defenses: true,
        traits: true,
        note: "Hunts in packs; watch for tripping bite.",
      })
      assert.equal(enc.version, vBefore + 1)
      assert.match(study.line, /AC 13/)
      const studiedPayload = buildBattleMapAppPayload(enc)
      const pWolf2 = studiedPayload.encounter.combatants.find(c => c.name === "Fen Hound") as any
      assert.equal(pWolf2.ac, 13)
      assert.equal(pWolf2.acDisplay, "13")
      assert.equal(pWolf2.exactAcKnown, true)
      assert.equal(pWolf2.speed, 40)
      assert.equal(pWolf2.playerIntel.defensesStudied, true)
      assert.ok(pWolf2.playerIntel.revealedTraits.includes("Pack Tactics"))
      assert.ok(pWolf2.playerIntel.notes.includes("Hunts in packs; watch for tripping bite."))

      // Fog hides observable gear & creatureType of unseen foes
      updateEncounterFog(enc, { enabled: true, clear: true, reveal: { id: "hero-only", x: 0, y: 0, w: 3, h: 3 } })
      moveTokenInEncounter(enc, heroName, 1, 1)
      moveTokenInEncounter(enc, "Hooded Arcanist", 18, 13)
      const fogPayload = buildBattleMapAppPayload(enc)
      const pMageHidden = fogPayload.encounter.combatants.find(c => c.name === "Hooded Arcanist") as any
      assert.equal(pMageHidden.playerIntel.creatureType, undefined)
      assert.deepEqual(pMageHidden.playerIntel.visibleArmor, [])
      assert.deepEqual(pMageHidden.playerIntel.visibleWeapons, [])
    } finally {
      if (characterExists(heroName)) deleteCharacter(heroName)
    }
  })

  test("combat tools emit spoiler-free playerLine and post-battle recap persists final board & events without blocking character deletion", () => {
    const heroName = "RecapHeroTest"
    const hero = new Character({
      name: heroName,
      characterClass: "Fighter",
      level: 1,
      abilityScores: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 10 },
      maxHP: 12,
      ac: 16,
    })
    saveCharacter(hero)
    const recapFile = lastEncounterRecapFile("recap-test-campaign")
    try {
      const enc = startEncounter(null, [
        { name: heroName, modifier: 10, team: "party" },
        { name: "Bog Guard", modifier: 0, monster: "Guard", team: "enemies" },
      ])
      generateEncounterMap(enc, { kind: "wilderness", size: "small", seed: "recap-seed" })
      moveTokenInEncounter(enc, heroName, 5, 5)
      moveTokenInEncounter(enc, "Bog Guard", 6, 5)

      // Party attacking enemy: playerLine keeps party d20 roll, omits "vs AC 16" and exact "/11 HP"
      const pAtk = encounterAttack(enc, { attacker: heroName, target: "Bog Guard", ability: "str", damageNotation: "1d8+3" })
      assert.doesNotMatch(pAtk.playerLine, /vs AC 16/)
      assert.doesNotMatch(pAtk.playerLine, /\/11\b/)
      assert.match(pAtk.playerLine, /^RecapHeroTest attacks Bog Guard: d20 /)

      // Enemy attacking party: playerLine omits enemy d20+mod & weapon dice, keeps Hero exact HP if hit
      enc.combatantNamed("Bog Guard").hp = enc.combatantNamed("Bog Guard").maxHp
      const eAtk = encounterAttack(enc, { attacker: "Bog Guard", target: heroName, action: "Spear" })
      assert.doesNotMatch(eAtk.playerLine, /d20 /)
      assert.doesNotMatch(eAtk.playerLine, /1d6/)
      assert.match(eAtk.playerLine, /^Bog Guard attacks RecapHeroTest → (hit|critical hit|miss)/)

      // applyDamage on enemy: playerLine masks exact HP
      const dmg = applyDamage(enc, "Bog Guard", 20)
      assert.ok(dmg.playerLine)
      assert.doesNotMatch(dmg.playerLine!, /\/11/)
      assert.match(dmg.playerLine!, /Bog Guard \(Down\)/)

      // Save post-battle recap snapshot and verify Battle Map payload builds in recap mode
      const saved = saveLastEncounterRecap(enc, {
        totalXPEarned: 25,
        xpPerSurvivor: 25,
        partyDefeated: false,
        defeatedEnemies: ["Bog Guard"],
      }, recapFile)
      const loaded = loadLastEncounterRecap(recapFile)
      assert.ok(loaded)
      assert.equal(loaded!.endedAt, saved.endedAt)
      assert.equal(loaded!.totalXPEarned, 25)

      const recapPayload = buildBattleMapAppPayload(Encounter.fromJSON(loaded!.snapshot), {
        recap: {
          endedAt: loaded!.endedAt,
          totalXPEarned: loaded!.totalXPEarned,
          xpPerSurvivor: loaded!.xpPerSurvivor,
          partyDefeated: loaded!.partyDefeated,
          defeatedEnemies: loaded!.defeatedEnemies,
        },
      })
      assert.equal(recapPayload.encounter.isRecap, true)
      assert.equal(recapPayload.encounter.recapMeta?.totalXPEarned, 25)
      assert.ok(recapPayload.encounter.recentEvents.length >= 2)

      // Saving a .last.json recap must NOT block assertNotInEncounter (deleting/modifying characters after combat)
      assert.doesNotThrow(() => assertNotInEncounter(null, heroName))
    } finally {
      clearLastEncounterRecap(recapFile)
      if (characterExists(heroName)) deleteCharacter(heroName)
    }
  })

  test("grid-connected combat: Difficult Terrain 2x cost, Opportunity Attacks, auto-cover, LOS, range/ranged-in-melee disadv, and grid-resolved AoE castSpell", async () => {
    const archerName = "GridArcherTest"
    const wizardName = "GridWizardTest"
    const archer = new Character({
      name: archerName,
      characterClass: "Fighter",
      level: 3,
      abilityScores: { str: 14, dex: 16, con: 14, int: 10, wis: 10, cha: 10 },
      maxHP: 28,
      ac: 16,
      speed: 30,
      proficiencies: ["Weapon Proficiencies: Simple and Martial weapons"],
      inventory: [
        { name: "Shortbow", equipped: true, slot: "weapon" },
        { name: "Longsword", equipped: true, slot: "weapon" },
      ],
    })
    const wizard = new Character({
      name: wizardName,
      characterClass: "Wizard",
      level: 5,
      abilityScores: { str: 8, dex: 14, con: 12, int: 18, wis: 10, cha: 10 },
      maxHP: 30,
      ac: 12,
      speed: 30,
      spells: [{ name: "Fireball", source: "class" }],
    })
    saveCharacter(archer)
    saveCharacter(wizard)

    try {
      const enc = startEncounter(null, [
        { name: archerName, modifier: 3, team: "party" },
        { name: wizardName, modifier: 2, team: "party" },
        { name: "Bandit A", hp: 100, maxHp: 100, ac: 12, modifier: 1, team: "enemies", monster: "Bandit" },
        { name: "Bandit B", hp: 100, maxHp: 100, ac: 12, modifier: 1, team: "enemies", monster: "Bandit" },
        { name: "Bandit C", hp: 100, maxHp: 100, ac: 12, modifier: 1, team: "enemies", monster: "Bandit" },
      ])
      // Force deterministic turn order: Archer -> Wizard -> Bandits
      enc.combatants = [
        enc.combatantNamed(archerName),
        enc.combatantNamed(wizardName),
        enc.combatantNamed("Bandit A"),
        enc.combatantNamed("Bandit B"),
        enc.combatantNamed("Bandit C"),
      ]
      enc.turnIndex = 0

      // Use a large wilderness map and pick a row with clear open floor across x=5..26 for controlled obstacle testing
      generateEncounterMap(enc, { kind: "wilderness", size: "large", complexity: 0, seed: "open-tactics" })
      const openGrid = (await import("./map/mapGenerator.js")).generateBattleMap(enc.battleMap!.config).grid
      const getCell = (x: number, y: number) => openGrid.cells[y * openGrid.w + x]
      let clearY = 12
      for (let y = 3; y < openGrid.h - 4; y++) {
        let ok = true
        for (let x = 5; x <= 26; x++) {
          if (getCell(x, y) !== 1) { ok = false; break }
        }
        if (ok) { clearY = y; break }
      }

      // 1. Difficult Terrain (2x movement cost) + Opportunity Attack trigger
      updateEncounterMapObject(enc, { id: "mud-1", kind: "difficult_terrain", label: "Deep Mud", x: 11, y: clearY, widthCells: 2, heightCells: 1 })
      moveTokenInEncounter(enc, archerName, 10, clearY)
      enc.combatantNamed(archerName).turnState = undefined // reset setup placement cost before testing turn movement
      moveTokenInEncounter(enc, "Bandit A", 10, clearY + 1) // adjacent (5 ft) to Archer
      // Move Archer 3 cells east across 2 mud cells: base 15 ft + 2*5 ft difficult = 25 ft cost, and leaves Bandit A's 5 ft reach!
      const moveRes = moveTokenInEncounter(enc, archerName, 13, clearY)
      assert.equal(moveRes.movedFt, 15)
      assert.equal(moveRes.effectiveCostFt, 25)
      assert.equal(moveRes.difficultCells, 2)
      assert.equal(moveRes.remainingSpeedFt, 5)
      assert.deepEqual(moveRes.opportunityAttacks, ["Bandit A"])
      assert.ok(moveRes.warnings?.some(w => /Opportunity Attack/i.test(w)))

      // Disengaging suppresses Opportunity Attacks
      moveTokenInEncounter(enc, archerName, 10, clearY)
      changeCondition(enc, archerName, "Disengaging", { add: true })
      const disengageMove = moveTokenInEncounter(enc, archerName, 13, clearY)
      assert.equal(disengageMove.opportunityAttacks, undefined)
      changeCondition(enc, archerName, "Disengaging", { add: false })

      // 2. Auto Half Cover (+2 AC) via pillar object
      moveTokenInEncounter(enc, archerName, 5, clearY)
      moveTokenInEncounter(enc, "Bandit A", 9, clearY) // 20 ft east
      moveTokenInEncounter(enc, "Bandit B", 25, clearY) // 100 ft east (> 80 ft Shortbow normal range -> Long Range disadv)
      moveTokenInEncounter(enc, "Bandit C", 25, clearY + 2)
      moveTokenInEncounter(enc, wizardName, 5, clearY + 2)

      updateEncounterMapObject(enc, { id: "pillar-1", kind: "pillar", label: "Stone Pillar", x: 7, y: clearY, widthCells: 1, heightCells: 1 })
      const coverAtk = encounterAttack(enc, { attacker: archerName, target: "Bandit A", weapon: "Shortbow" })
      assert.equal(coverAtk.tactical?.cover, "half")
      assert.equal(coverAtk.attack?.targetAC, 14) // Bandit AC 12 + 2 Half Cover!
      assert.match(coverAtk.playerLine, /Half Cover/)

      // 3. Auto Three-Quarters Cover (+5 AC) via 2 pillars
      updateEncounterMapObject(enc, { id: "pillar-2", kind: "pillar", label: "Fallen Column", x: 8, y: clearY, widthCells: 1, heightCells: 1 })
      const cover34Atk = encounterAttack(enc, { attacker: archerName, target: "Bandit A", weapon: "Shortbow" })
      assert.equal(cover34Atk.tactical?.cover, "three-quarters")
      assert.equal(cover34Atk.attack?.targetAC, 17) // Bandit AC 12 + 5 Three-Quarters Cover!

      // 4. Wall object blocks Line of Sight (Total Cover)
      updateEncounterMapObject(enc, { id: "wall-1", kind: "wall", label: "Thick Wall", x: 7, y: clearY - 2, widthCells: 1, heightCells: 5 })
      const wallAtk = encounterAttack(enc, { attacker: archerName, target: "Bandit A", weapon: "Shortbow" })
      assert.equal(wallAtk.tactical?.blockedByWall, true)
      assert.equal(wallAtk.tactical?.cover, "total")
      assert.ok(wallAtk.tactical?.warnings?.some(w => /blocked line of sight/i.test(w)))

      // Remove wall/pillars for range & melee-crowding tests
      updateEncounterMapObject(enc, { remove: true, id: "wall-1" })
      updateEncounterMapObject(enc, { remove: true, id: "pillar-1" })
      updateEncounterMapObject(enc, { remove: true, id: "pillar-2" })

      // 5. Long Range Disadvantage (Shortbow at 100 ft > 80 ft normal range)
      const longRangeAtk = encounterAttack(enc, { attacker: archerName, target: "Bandit B", weapon: "Shortbow" })
      assert.equal(longRangeAtk.attack?.roll.mode, "disadvantage")
      assert.ok(longRangeAtk.tactical?.autoDisadvantageReasons?.some(r => /long range/i.test(r)))

      // 6. Ranged-in-Melee Disadvantage (hostile within 5 ft of archer)
      moveTokenInEncounter(enc, "Bandit C", 5, clearY - 1) // 5 ft north of archer
      const crowdedAtk = encounterAttack(enc, { attacker: archerName, target: "Bandit A", weapon: "Shortbow" })
      assert.equal(crowdedAtk.attack?.roll.mode, "disadvantage")
      assert.ok(crowdedAtk.tactical?.autoDisadvantageReasons?.some(r => /hostile within 5 ft/i.test(r)))

      // 7. Out-of-melee-reach warning on Longsword at 20 ft
      const reachWarn = encounterAttack(enc, { attacker: archerName, target: "Bandit A", weapon: "Longsword" })
      assert.ok(reachWarn.tactical?.warnings?.some(w => /out of melee reach/i.test(w)))

      // 8. Grid-resolved AoE castSpell (Fireball: auto-infers circle 20 ft, hits Bandit A & B, excludes Bandit C behind wall!)
      endTurn(enc) // Wizard's turn
      assert.equal(enc.getCurrentTurn().name, wizardName)
      for (const n of ["Bandit A", "Bandit B", "Bandit C"]) {
        const b = enc.combatantNamed(n)
        b.hp = b.maxHp // ensure all three bandits are alive for the AoE blast test
      }
      moveTokenInEncounter(enc, "Bandit A", 20, clearY)
      moveTokenInEncounter(enc, "Bandit B", 21, clearY)
      moveTokenInEncounter(enc, "Bandit C", 23, clearY) // inside 20 ft radius from (20.5, clearY+0.5), but put a solid wall between them!
      updateEncounterMapObject(enc, { id: "blast-wall", kind: "wall", label: "Stone Partition", x: 22, y: clearY - 2, widthCells: 1, heightCells: 5 })

      const castRes = castSpell(enc, {
        caster: wizardName,
        spell: "Fireball",
        aoe: { x: 20.5, y: clearY + 0.5 },
      })
      assert.deepEqual(castRes.aoeTargets?.sort(), ["Bandit A", "Bandit B"])
      assert.deepEqual(castRes.aoeBlockedByCover, ["Bandit C"])
      assert.ok(enc.battleMap?.aoes.some(a => a.id === "spell-fireball" && a.shape === "circle" && a.sizeFt === 20))
      assert.equal(enc.combatantNamed("Bandit C").hp, enc.combatantNamed("Bandit C").maxHp, "Bandit C behind solid wall takes no Fireball damage")
      assert.ok(enc.combatantNamed("Bandit A").hp < enc.combatantNamed("Bandit A").maxHp || enc.combatantNamed("Bandit B").hp < enc.combatantNamed("Bandit B").maxHp)
    } finally {
      for (const n of [archerName, wizardName]) {
        if (characterExists(n)) deleteCharacter(n)
      }
    }
  })

  test("LOS Fog of War blocks vision behind solid walls, auto-updates on party movement, and separates active vision from explored shroud", () => {
    const enc = new Encounter([
      { name: "Scout", hp: 20, maxHp: 20, ac: 14, initiative: 18, isPersistedCharacter: false, xp: 0, team: "party", sizeCategory: "Medium" },
      { name: "Hidden Foe", hp: 12, maxHp: 12, ac: 12, initiative: 10, isPersistedCharacter: false, xp: 50, team: "enemies", monsterName: "Bandit", sizeCategory: "Medium" },
    ])
    generateEncounterMap(enc, { kind: "wilderness", size: "small", complexity: 0, seed: "fog-los-test", fogEnabled: true, revealPartyRadiusFt: 30 })
    // Place Scout on the north side of a solid mill wall and Hidden Foe right behind the wall (within 20 ft, but blocked by wall!)
    updateEncounterMapObject(enc, { id: "mill-wall", kind: "wall", label: "Stone Mill Wall", x: 0, y: 5, widthCells: 14, heightCells: 1 })
    moveTokenInEncounter(enc, "Scout", 2, 2)
    moveTokenInEncounter(enc, "Hidden Foe", 2, 7)

    const p1 = buildBattleMapAppPayload(enc)
    assert.equal(p1.fogView.enabled, true)
    const inRects = (x: number, y: number, rects: { x: number; y: number; w: number; h: number }[]) =>
      rects.some(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)

    // Scout's own cell (2,2) and wall face (2,5) are actively visible; cell behind wall (2,7) is blocked!
    assert.equal(inRects(2, 2, p1.fogView.active), true)
    assert.equal(inRects(2, 5, p1.fogView.active), true)
    assert.equal(inRects(2, 7, p1.fogView.active), false)
    const foeHidden = p1.encounter.combatants.find(c => c.name === "Hidden Foe") as any
    assert.equal(foeHidden.playerIntel.creatureType, undefined, "enemy behind solid wall must stay hidden under fog")

    // Move Scout far east to (17, 2) — fog auto-updates around new position, while old (2,2) stays in explored shroud (NOT active)!
    moveTokenInEncounter(enc, "Scout", 17, 2)
    const p2 = buildBattleMapAppPayload(enc)
    assert.equal(inRects(17, 2, p2.fogView.active), true, "moved party token must always be inside active LOS vision")
    assert.equal(inRects(2, 2, p2.fogView.active), false, "far previous cell leaves active vision")
    assert.equal(inRects(2, 2, p2.fogView.explored), true, "far previous cell remains remembered in explored shroud")

    // Move Scout around the wall to (14, 7) and west to (6, 7) -> now has direct unobstructed LOS to Hidden Foe at (2, 7)!
    moveTokenInEncounter(enc, "Scout", 6, 7)
    const p3 = buildBattleMapAppPayload(enc)
    assert.equal(inRects(2, 7, p3.fogView.active), true)
    const foeVisible = p3.encounter.combatants.find(c => c.name === "Hidden Foe") as any
    assert.equal(foeVisible.playerIntel.creatureType, "Humanoid", "enemy in unobstructed active LOS becomes visible")

    // Clear resets both revealed and explored cleanly
    updateEncounterFog(enc, { clear: true })
    assert.deepEqual(enc.battleMap?.fog.revealed, [])
    assert.deepEqual(enc.battleMap?.fog.explored, [])
  })
})
