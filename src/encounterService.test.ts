import "./testDataDir.js"
import { dataDir } from "./paths.js";
import { describe, test, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { Character } from "./character.js";
import { setWeaponMasteries } from "./characterBuilder.js";
import { save, slugify } from "./characterStore.js";
import { Encounter, type Combatant } from "./encounter.js";
import { attackOnTurn, endTurn, attacksPerAction, checkTurnCost, addDamageModifier, applyEncounterDamage, defenseAgainst, depositLoot, endEncounterRewards, isPartyDefeated, PARTY_DEFEATED_GUIDANCE, rollFightSpoils, partyCombatantFilter, assertNotInEncounter, awardEncounterXP, endEncounterLogText, markDefeatedNPCs, resolveCombatant, encounterAttack, weaponAttack, extrasFor, targetCreatureType, encounterSnapshotFile, loadEncounterSnapshot, saveEncounterSnapshot, withSavedEncounter, adjustHpInEncounter, lootCombatant, lootAllCombatants, applyDamage, healTarget, changeCondition, checkFightCombatants, endEncounterNotes, initiativeModifier, startEncounter, toggleConditionInEncounter } from "./encounterService.js";
import { load } from "./characterStore.js";
import { generateHoard, inventoryName } from "./loot.js";
import os from "os";
import { Campaign } from "./campaign.js";

const charactersDir = path.join(dataDir, "characters");

// Only delete the files this test creates -- never the whole directory (real saved characters live there).
const createdNames: string[] = [];
afterEach(() => {
  mock.restoreAll();
  for (const name of createdNames) {
    fs.rmSync(path.join(charactersDir, `${slugify(name)}.json`), { force: true });
  }
  createdNames.length = 0;
});

function persisted(name: string): Character {
  const character = new Character({
    name,
    abilityScores: { str: 10, dex: 14, con: 10, int: 10, wis: 10, cha: 10 },
    maxHP: 10,
    ac: 12,
  });
  save(character);
  createdNames.push(name);
  return character;
}

function combatant(overrides: Partial<Combatant>): Combatant {
  return { name: "X", ac: 10, hp: 10, maxHp: 10, initiative: 10, isPersistedCharacter: false, xp: 0, ...overrides };
}

describe("startEncounter", () => {
  test("refuses to replace an encounter that is still active", () => {
    const active = new Encounter([combatant({ name: "A" })]);
    assert.throws(
      () => startEncounter(active, [{ name: "B", modifier: 0, hp: 5, maxHp: 5, ac: 10 }]),
      /already active/,
    );
  });

  test("refuses ad-hoc stats no SRD creature could have", () => {
    const base = { name: "Blob", modifier: 0, hp: 5, maxHp: 5, ac: 10 };
    assert.throws(() => startEncounter(null, [{ ...base, maxHp: 1001, hp: 1001 }]), /maxHp must be a whole number from 1 to 1000/);
    assert.throws(() => startEncounter(null, [{ ...base, hp: 6 }]), /hp must be a whole number from 0 to 5/);
    assert.throws(() => startEncounter(null, [{ ...base, ac: 31 }]), /ac must be/);
    assert.throws(() => startEncounter(null, [{ ...base, modifier: 16 }]), /modifier must be/);
    assert.throws(() => startEncounter(null, [{ ...base, xp: 155_001 }]), /xp must be a whole number from 0 to 155000/);
    assert.doesNotThrow(() => startEncounter(null, [{ ...base, hp: 1000, maxHp: 1000, ac: 30, modifier: 15, xp: 155_000 }]));
  });

  test("resolves ad-hoc, SRD monster, and persisted combatants", () => {
    persisted("ESvc Hero");
    const e = startEncounter(null, [
      { name: "ESvc Hero", modifier: 0 },
      { name: "Goblin 1", modifier: 0, monster: "Goblin", team: "enemies" },
      { name: "Statue", modifier: 0, hp: 7, maxHp: 7, ac: 15 },
    ]);
    const hero = e.combatants.find(c => c.name === "ESvc Hero")!;
    assert.equal(hero.isPersistedCharacter, true);
    assert.equal(hero.ac, 12);
    const goblin = e.combatants.find(c => c.name === "Goblin 1")!;
    assert.equal(goblin.monsterName, "Goblin");
    assert.equal(goblin.hp, goblin.maxHp);
    assert.equal(e.combatants.find(c => c.name === "Statue")!.hp, 7);
  });

  test("an ad-hoc combatant without hp/maxHp/ac is rejected", () => {
    assert.throws(() => startEncounter(null, [{ name: "Ghost", modifier: 0 }]), /must have hp, maxHp, and ac/);
  });

  test("two monsters with the same name are rejected", () => {
    assert.throws(
      () => startEncounter(null, [
        { name: "Goblin", modifier: 0, monster: "Goblin" },
        { name: "Goblin", modifier: 0, monster: "Goblin" },
      ]),
      /Duplicate combatant name/,
    );
  });
});

describe("assertNotInEncounter", () => {
  test("throws for a persisted character in the active encounter, case-insensitively", () => {
    const e = new Encounter([combatant({ name: "Mira", isPersistedCharacter: true })]);
    assert.throws(() => assertNotInEncounter(e, "mira"), /in the active encounter/);
  });

  test("matches by slug, so a differently-spelled name for the same file is still blocked", () => {
    const e = new Encounter([combatant({ name: "Bob Smith", isPersistedCharacter: true })]);
    assert.throws(() => assertNotInEncounter(e, "bob_smith"), /in the active encounter/);
  });

  test("allows deleting anyone when there's no encounter, or they aren't in it", () => {
    assert.doesNotThrow(() => assertNotInEncounter(null, "Mira"));
    const e = new Encounter([combatant({ name: "Mira", isPersistedCharacter: true }), combatant({ name: "Goblin" })]);
    assert.doesNotThrow(() => assertNotInEncounter(e, "Bob"));
    assert.doesNotThrow(() => assertNotInEncounter(e, "Goblin")); // monsters aren't saved characters
  });
});

describe("awardEncounterXP", () => {
  function setup() {
    const a = new Character({ name: "A", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10 });
    const b = new Character({ name: "B", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10 });
    const encounter = new Encounter([
      combatant({ name: "A", isPersistedCharacter: true, team: "party" }),
      combatant({ name: "B", isPersistedCharacter: true, team: "party" }),
      combatant({ name: "Orc", hp: 0, xp: 101, team: "enemies" }),
    ]);
    const byName: Record<string, Character> = { A: a, B: b };
    return { encounter, byName };
  }

  test("splits the XP evenly (rounded down) among survivors", () => {
    const { encounter, byName } = setup();
    const saved: string[] = [];
    const result = awardEncounterXP(encounter, n => byName[n], c => saved.push(c.name));
    assert.equal(result.total, 101);
    assert.equal(result.xpEach, 50);
    assert.equal(byName.A.xp, 50);
    assert.equal(byName.B.xp, 50);
    assert.deepEqual(saved, ["A", "B"]);
  });

  test("names survivors whose XP now reaches the next level", () => {
    const { encounter, byName } = setup();
    byName.A.xp = 280;
    const result = awardEncounterXP(encounter, n => byName[n], () => {});
    assert.deepEqual(result.readyToLevel, ["A"]);
  });

  test("a failed load saves nobody, so a retry can't pay anyone twice", () => {
    const { encounter, byName } = setup();
    const saved: string[] = [];
    const load = (n: string) => {
      if (n === "B") throw new Error('Character "B" does not exist.');
      return byName[n];
    };
    assert.throws(() => awardEncounterXP(encounter, load, c => saved.push(c.name)), /does not exist/);
    assert.deepEqual(saved, []);
    assert.equal(byName.A.xp, 0);
  });

  test("no survivors awards nothing", () => {
    const encounter = new Encounter([
      combatant({ name: "A", isPersistedCharacter: true, hp: 0, isDead: true }),
      combatant({ name: "Orc", xp: 50 }),
    ]);
    const result = awardEncounterXP(encounter, () => { throw new Error("unused"); }, () => { throw new Error("unused"); });
    assert.equal(result.xpEach, 0);
    assert.deepEqual(result.survivors, []);
  });

  test("a hero downed but alive at the end is listed as down, not a survivor, and still gets a share", () => {
    const encounter = new Encounter([
      combatant({ name: "Up", isPersistedCharacter: true, hp: 10 }),
      combatant({ name: "Down", isPersistedCharacter: true, hp: 0 }),
      combatant({ name: "Orc", xp: 50, hp: 0 }),
    ]);
    const saved: string[] = [];
    const result = awardEncounterXP(
      encounter,
      name => new Character({ name, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10 }),
      c => { saved.push(c.name); },
    );
    assert.deepEqual(result.survivors, ["Up"]);
    assert.deepEqual(result.down, ["Down"]);
    assert.equal(result.xpEach, 25);
    assert.deepEqual(saved.sort(), ["Down", "Up"]);
  });
});

describe("a defeated party", () => {
  const fight = () => new Encounter([
    combatant({ name: "Mira", isPersistedCharacter: true, hp: 0, team: "party" }),
    combatant({ name: "Mabry", isPersistedCharacter: true, hp: 0, isDead: true, team: "party" }),
    combatant({ name: "Goblin 1", monsterName: "Goblin", hp: 7, xp: 50, team: "enemies" }),
    combatant({ name: "Goblin 2", monsterName: "Goblin", hp: 3, xp: 50, team: "enemies" }),
  ]);

  test("is detected only when every party member is at 0 HP or dead", () => {
    assert.equal(isPartyDefeated(fight()), true);
    const standing = fight();
    standing.combatantNamed("Mira").hp = 4;
    assert.equal(isPartyDefeated(standing), false);
    assert.equal(isPartyDefeated(new Encounter([combatant({ name: "Goblin" })])), false); // no party at all
  });

  test("lists the dying hero as down and logs who the party fell to", () => {
    const encounter = fight();
    const result = awardEncounterXP(
      encounter,
      name => new Character({ name, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10 }),
      () => {},
    );
    assert.deepEqual(result.survivors, []);
    assert.deepEqual(result.down, ["Mira"]);
    assert.equal(
      endEncounterLogText(encounter, 0),
      "Encounter ended: 0 XP earned. The party fell to 2 Goblins. Down: Mira. Fallen: Mabry. Defeated: none.",
    );
    encounter.combatantNamed("Mabry").isDead = false;
    assert.equal(
      endEncounterLogText(encounter, 0),
      "Encounter ended: 0 XP earned. The party fell to 2 Goblins. Down: Mira, Mabry. Defeated: none.",
    );
    assert.match(PARTY_DEFEATED_GUIDANCE, /each downed character is stable: heal 1 when they wake/);
  });
});

describe("encounterAttack", () => {
  const goblin = (overrides: Partial<Combatant> = {}) =>
    combatant({ name: "Goblin", monsterName: "Goblin", ac: 15, hp: 7, maxHp: 7, xp: 50, ...overrides });

  test("a monster's SRD attack hits a saved character and updates their sheet", () => {
    const hero = persisted("EA Hero");
    const encounter = new Encounter([goblin(), combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 10, maxHp: 10 })]);
    mock.method(Math, "random", () => 0.99); // every die rolls its max: a nat 20
    const outcome = encounterAttack(encounter, { attacker: "Goblin", target: hero.name, action: "scimitar" });
    assert.equal(outcome.attack?.hit, true);
    assert.equal(outcome.attack?.damage?.critical, true);
    assert.equal(outcome.damageTotal, 14); // crit 2d6+2 at max; hp then clamps at 0
    assert.equal(load(hero.name).hp, 0);
    assert.match(outcome.line, /^Goblin attacks EA Hero: d20 20 \+ 4 = 24 \(nat 20\) vs AC 12 → critical hit/);
  });

  test("a save action halves damage on a successful save", () => {
    const encounter = new Encounter([
      combatant({ name: "Dragon", monsterName: "Adult Red Dragon", ac: 19, hp: 256, maxHp: 256 }),
      combatant({ name: "Orc", monsterName: "Orc", ac: 13, hp: 15, maxHp: 15 }),
    ]);
    mock.method(Math, "random", () => 0.99); // save: 20 + 1 = 21 vs DC 21; breath: 18d6 = 108
    const outcome = encounterAttack(encounter, { attacker: "Dragon", target: "Orc", action: "Fire Breath" });
    assert.equal(outcome.save?.success, true);
    assert.equal(outcome.damageTotal, 54);
    assert.equal(outcome.target.hp, 0);
    assert.match(outcome.line, /takes 54 \(half\)/);
  });

  test("cover raises the target's AC and its Dex save", () => {
    const encounter = new Encounter([goblin(), combatant({ name: "Orc", monsterName: "Orc", ac: 13, hp: 15, maxHp: 15 })]);
    assert.equal(encounterAttack(encounter, { attacker: "Goblin", target: "Orc", action: "Scimitar", cover: "half" }).attack?.targetAC, 15);
    assert.equal(encounterAttack(encounter, { attacker: "Goblin", target: "Orc", action: "Scimitar", cover: "three-quarters" }).attack?.targetAC, 18);
    const breath = new Encounter([
      combatant({ name: "Dragon", monsterName: "Adult Red Dragon", ac: 19, hp: 256, maxHp: 256 }),
      combatant({ name: "Orc", monsterName: "Orc", ac: 13, hp: 150, maxHp: 150 }),
    ]);
    const save = encounterAttack(breath, { attacker: "Dragon", target: "Orc", action: "Fire Breath", cover: "half" }).save!;
    assert.equal(save.roll.modifier, 1 + 2); // Orc Dex +1, half cover +2
  });

  test("Blood Frenzy gives advantage only against a wounded target", () => {
    const make = (hp: number) => new Encounter([
      combatant({ name: "Quippers", monsterName: "Swarm of Quippers", ac: 13, hp: 28, maxHp: 28 }),
      combatant({ name: "Orc", monsterName: "Orc", ac: 13, hp, maxHp: 15 }),
    ]);
    const wounded = encounterAttack(make(10), { attacker: "Quippers", target: "Orc", action: "Bites" });
    assert.equal(wounded.attack?.roll.mode, "advantage");
    assert.match(wounded.line, /Blood Frenzy/);
    assert.equal(encounterAttack(make(15), { attacker: "Quippers", target: "Orc", action: "Bites" }).attack?.roll.mode, "normal");
  });

  test("a prone target in the melee zone grants advantage; out of melee, disadvantage", () => {
    const make = (zone: "melee" | "near") =>
      new Encounter([goblin(), combatant({ name: "Orc", monsterName: "Orc", ac: 13, hp: 15, maxHp: 15, zone, conditions: [{ name: "Prone" }] })]);
    assert.equal(encounterAttack(make("melee"), { attacker: "Goblin", target: "Orc", action: "Scimitar" }).attack?.roll.mode, "advantage");
    assert.equal(encounterAttack(make("near"), { attacker: "Goblin", target: "Orc", action: "Scimitar" }).attack?.roll.mode, "disadvantage");
  });

  test("a monster at 0 HP can't attack", () => {
    const encounter = new Encounter([combatant({ name: "Goblin", monsterName: "Goblin", ac: 15, hp: 0, maxHp: 7 }), combatant({ name: "Orc", monsterName: "Orc", ac: 13, hp: 15, maxHp: 15 })]);
    assert.throws(() => encounterAttack(encounter, { attacker: "Goblin", target: "Orc", action: "Scimitar" }), /Goblin is at 0 HP/);
  });

  test("a dead saved character with hp left can't attack", () => {
    const encounter = new Encounter([goblin(), combatant({ name: "Dead Hero", isPersistedCharacter: true, isDead: true, ac: 12, hp: 10, maxHp: 10 })]);
    assert.throws(() => encounterAttack(encounter, { attacker: "Dead Hero", target: "Goblin", ability: "str", damageNotation: "1d6" }), /Dead Hero is dead/);
  });

  test("an unknown action lists the real ones; a saved attacker needs ability and dice", () => {
    const hero = persisted("EA Archer");
    const encounter = new Encounter([goblin(), combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 10, maxHp: 10 })]);
    assert.throws(() => encounterAttack(encounter, { attacker: "Goblin", target: hero.name, action: "Fireball" }), /no action "Fireball". Actions: Scimitar, Shortbow/);
    assert.throws(() => encounterAttack(encounter, { attacker: hero.name, target: "Goblin" }), /pass weapon, or ability and damageNotation/);
  });

  test("a creature whose attack deals a fixed amount (a rat's 1) can attack", () => {
    const encounter = new Encounter([combatant({ name: "Rat", monsterName: "Rat", ac: 10, hp: 1, maxHp: 1 }), goblin()]);
    mock.method(Math, "random", () => 0.99);
    const outcome = encounterAttack(encounter, { attacker: "Rat", target: "Goblin", action: "Bite" });
    assert.equal(outcome.damageTotal, 1); // fixed damage isn't doubled on a crit
    assert.equal(outcome.target.hp, 6);
  });

  test("an attack's extra effect is returned as actionText and flagged in the line", () => {
    const encounter = new Encounter([combatant({ name: "Spider", monsterName: "Giant Spider", ac: 14, hp: 26, maxHp: 26 }), goblin({ hp: 50, maxHp: 50 })]);
    mock.method(Math, "random", () => 0.99);
    const outcome = encounterAttack(encounter, { attacker: "Spider", target: "Goblin", action: "Bite" });
    assert.match(outcome.actionText ?? "", /Constitution saving throw/);
    assert.match(outcome.line, /extra effect: see actionText/);
  });

  test("damage that belongs to an attack's own save isn't applied on the hit", () => {
    const encounter = new Encounter([combatant({ name: "Aboleth", monsterName: "Aboleth", ac: 17, hp: 135, maxHp: 135 }), goblin({ hp: 50, maxHp: 50 })]);
    mock.method(Math, "random", () => 0.99);
    const outcome = encounterAttack(encounter, { attacker: "Aboleth", target: "Goblin", action: "Tentacle" });
    assert.equal(outcome.damageTotal, 29); // crit 2d6+5 at max = 4 dice of 6 + 5; the disease's 1d12 is left to its save
  });

  test("a monster target saves with its listed save bonus, and auto-fails Dex saves while paralyzed", () => {
    const dragons = (conditions: { name: string }[] = []) =>
      new Encounter([
        combatant({ name: "Breather", monsterName: "Adult Red Dragon", ac: 19, hp: 256, maxHp: 256 }),
        combatant({ name: "Target", monsterName: "Adult Red Dragon", ac: 19, hp: 256, maxHp: 256, conditions }),
      ]);
    mock.method(Math, "random", () => 0.99);
    const free = encounterAttack(dragons(), { attacker: "Breather", target: "Target", action: "Fire Breath" });
    assert.equal(free.save?.roll.modifier, 6); // Dex save +6, not the +0 Dex modifier
    const paralyzed = encounterAttack(dragons([{ name: "Paralyzed" }]), { attacker: "Breather", target: "Target", action: "Fire Breath" });
    assert.equal(paralyzed.save?.success, false);
  });
});

describe("monster defenses come from the stat block", () => {
  const monster = (name: string, monsterName: string, hp: number) => combatant({ name, monsterName, ac: 10, hp, maxHp: hp });
  const dragon = () => monster("Dragon", "Adult Red Dragon", 256);

  test("a fire-immune target takes nothing from fire, with no flag passed", () => {
    const encounter = new Encounter([dragon(), monster("Twin", "Adult Red Dragon", 256)]);
    mock.method(Math, "random", () => 0.99);
    const outcome = encounterAttack(encounter, { attacker: "Dragon", target: "Twin", action: "Fire Breath" });
    assert.equal(outcome.damageTotal, 0);
    assert.equal(outcome.target.hp, 256);
    assert.match(outcome.line, /\(immune\)/);
  });

  test("a vulnerable target takes double, per damage type", () => {
    const encounter = new Encounter([monster("Ogre", "Ogre", 59), monster("Skeleton", "Skeleton", 13)]);
    mock.method(Math, "random", () => 0.99); // nat 20: Greatclub 4d8+4 = 36 bludgeoning, doubled
    const outcome = encounterAttack(encounter, { attacker: "Ogre", target: "Skeleton", action: "Greatclub" });
    assert.equal(outcome.attack?.damage?.scaling, "vulnerable");
    assert.equal(outcome.damageTotal, 72);
  });

  test("a conditional defense is reported, not applied", () => {
    const encounter = new Encounter([monster("Ogre", "Ogre", 59), monster("Spawn", "Vampire Spawn", 82)]);
    mock.method(Math, "random", () => 0.99);
    const outcome = encounterAttack(encounter, { attacker: "Ogre", target: "Spawn", action: "Greatclub" });
    assert.equal(outcome.damageTotal, 36);
    assert.deepEqual(outcome.conditionalDefenses, ["bludgeoning, piercing, and slashing from nonmagical weapons"]);
    assert.match(outcome.line, /not applied, DM's call: Spawn has "bludgeoning, piercing, and slashing from nonmagical weapons"/);
  });

  test("an explicit flag overrides the stat block", () => {
    const encounter = new Encounter([dragon(), monster("Twin", "Adult Red Dragon", 256)]);
    mock.method(Math, "random", () => 0.99); // the save succeeds: 108 halves to 54
    const outcome = encounterAttack(encounter, { attacker: "Dragon", target: "Twin", action: "Fire Breath", immune: false });
    assert.equal(outcome.damageTotal, 54);
  });

  test("encounter damage with a damageType applies a monster's defenses", () => {
    const encounter = new Encounter([dragon(), monster("Skeleton", "Skeleton", 13)]);
    assert.equal(applyEncounterDamage(encounter, "Dragon", 30, { damageType: "fire" }).hp, 256);
    assert.equal(applyEncounterDamage(encounter, "Skeleton", 5, { damageType: "bludgeoning" }).hp, 3);
    assert.equal(applyEncounterDamage(encounter, "Skeleton", 2, { damageType: "piercing" }).hp, 1);
    assert.equal(applyEncounterDamage(encounter, "Dragon", 10).hp, 246);
  });

  test("defenseAgainst reads exact entries only", () => {
    const spawn = monster("Spawn", "Vampire Spawn", 82);
    assert.deepEqual(defenseAgainst(spawn, "Necrotic"), { resistant: true, vulnerable: false, immune: false });
    assert.equal(defenseAgainst(spawn, "slashing").resistant, false);
    assert.match(defenseAgainst(spawn, "slashing").conditional ?? "", /nonmagical/);
    assert.deepEqual(defenseAgainst(combatant({ name: "Hero", isPersistedCharacter: true }), "fire", ["fire"]), { resistant: true, vulnerable: false, immune: false });
  });
});

describe("lootCombatant", () => {
  const downedGoblin = () => combatant({ name: "Goblin", monsterName: "Goblin", ac: 15, hp: 0, maxHp: 7 });

  test("a downed goblin's gear and coins go onto the looter's sheet, once", () => {
    const hero = persisted("LT Hero");
    const encounter = new Encounter([downedGoblin(), combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 10, maxHp: 10 })]);
    mock.method(Math, "random", () => 0.99);
    const before = encounter.version;
    const loot = lootCombatant(encounter, "Goblin", hero.name);
    assert.ok(encounter.version > before); // so the fight is re-saved with the looted flag
    assert.equal(loot.gp, 3);
    const sheet = load(hero.name);
    assert.deepEqual(sheet.inventory.map(i => i.name).sort(), ["Arrows (20)", "Leather Armor", "Scimitar", "Shield", "Shortbow"]);
    assert.equal(sheet.gold, 3);
    assert.throws(() => lootCombatant(encounter, "Goblin", hero.name), /already been searched/);
  });

  test("a misspelled looter is refused before the body is marked searched", () => {
    const hero = persisted("LT Typo");
    const encounter = new Encounter([downedGoblin(), combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 10, maxHp: 10 })]);
    assert.throws(() => lootCombatant(encounter, "Goblin", "LT Tpyo"), /does not exist/);
    assert.equal(encounter.combatantNamed("Goblin").looted, undefined);
    assert.ok(lootCombatant(encounter, "Goblin", hero.name).items.length > 0);
  });

  test("a creature still standing, or a saved character, can't be looted", () => {
    const hero = persisted("LT Victim");
    const encounter = new Encounter([
      combatant({ name: "Goblin", monsterName: "Goblin", ac: 15, hp: 3, maxHp: 7 }),
      combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 0, maxHp: 10 }),
    ]);
    assert.throws(() => lootCombatant(encounter, "Goblin"), /still standing.*Sleight of Hand/);
    assert.throws(() => lootCombatant(encounter, hero.name), /saved character/);
  });
});

describe("encounter snapshots", () => {
  test("a saved encounter comes back with its turn, round and version; null removes the file", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dnd-snap-")), "active-encounter.json");
    const encounter = new Encounter([combatant({ name: "A", initiative: 20 }), combatant({ name: "B", initiative: 10 })]);
    encounter.nextTurn();
    encounter.applyDamage("A", 3);
    saveEncounterSnapshot(encounter, file);
    const restored = loadEncounterSnapshot(file)!;
    assert.equal(restored.getCurrentTurn().name, "B");
    assert.equal(restored.round, encounter.round);
    assert.equal(restored.version, encounter.version);
    assert.equal(restored.combatants.find(c => c.name === "A")!.hp, 7);
    saveEncounterSnapshot(null, file);
    assert.equal(loadEncounterSnapshot(file), null);
  });

  test("withSavedEncounter saves a change even when the call throws, and writes nothing when nothing changed", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dnd-snap-")), "active-encounter.json");
    saveEncounterSnapshot(new Encounter([combatant({ name: "A" }), combatant({ name: "B" })]), file);
    let current: Encounter | null = null;
    const set = (e: Encounter | null) => (current = e);
    const get = () => current;

    await assert.rejects(withSavedEncounter(set, get, () => {
      current!.applyDamage("A", 3);
      throw new Error("part-way failure");
    }, file));
    assert.equal(loadEncounterSnapshot(file)!.combatants.find(c => c.name === "A")!.hp, 7);

    fs.utimesSync(file, 0, 0); // a rewrite would bump the mtime
    await withSavedEncounter(set, get, () => current!.getCurrentTurn(), file);
    assert.equal(fs.statSync(file).mtimeMs, 0);

    await withSavedEncounter(set, get, () => { current = null; }, file);
    assert.equal(fs.existsSync(file), false);
  });

  test("each campaign has its own fight; a fight in the old shared file goes to the first campaign that looks", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-snap-"));
    const legacy = path.join(root, "active-encounter.json");
    assert.equal(encounterSnapshotFile(null, root), legacy);
    saveEncounterSnapshot(new Encounter([combatant({ name: "Old" })]), legacy);
    const alpha = encounterSnapshotFile("Alpha", root);
    assert.equal(fs.existsSync(legacy), false);
    assert.equal(loadEncounterSnapshot(alpha)!.combatants[0].name, "Old");
    const beta = encounterSnapshotFile("Beta", root);
    assert.notEqual(beta, alpha);
    assert.equal(loadEncounterSnapshot(beta), null);
  });

  test("a snapshot deleted between the exists check and the read loads as null", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dnd-snap-")), "active-encounter.json");
    const exists = mock.method(fs, "existsSync", () => true);
    try {
      assert.equal(loadEncounterSnapshot(file), null);
    } finally {
      exists.mock.restore();
    }
  });

  test("an unreadable snapshot is moved aside, not fatal and not overwritten", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-snap-"));
    const file = path.join(dir, "active-encounter.json");
    fs.writeFileSync(file, "{not json");
    mock.method(console, "error", () => {});
    assert.equal(loadEncounterSnapshot(file), null);
    assert.equal(fs.existsSync(file), false);
    const aside = fs.readdirSync(dir).filter(f => f.startsWith("active-encounter.json.corrupt-"));
    assert.equal(aside.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, aside[0]), "utf8"), "{not json");
  });
});

describe("encounter view edits", () => {
  test("a saved character's temporary HP shows on their combatant and follows their sheet", () => {
    const hero = persisted("EV Temp");
    hero.addTempHP(5);
    save(hero);
    const encounter = startEncounter(null, [{ name: hero.name, modifier: 0 }, { name: "Rat", monster: "Rat", modifier: 0 }]);
    assert.equal(encounter.combatantNamed(hero.name).tempHp, 5);
    adjustHpInEncounter(encounter, hero.name, -3); // 3 damage, all absorbed by temp HP
    assert.equal(encounter.combatantNamed(hero.name).tempHp, 2);
    assert.equal(encounter.combatantNamed(hero.name).hp, 10);
  });

  test("a negative change is damage and a positive one healing, through a saved character's sheet; repeats add up", () => {
    const hero = persisted("EV Hero");
    const encounter = new Encounter([combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 10, maxHp: 10 }), combatant({ name: "Rat" })]);
    adjustHpInEncounter(encounter, hero.name, -1);
    assert.equal(adjustHpInEncounter(encounter, hero.name, -1).hp, 8); // two quick clicks, two damage
    assert.equal(load(hero.name).hp, 8);
    assert.equal(adjustHpInEncounter(encounter, hero.name, 1).hp, 9);
    assert.equal(load(hero.name).hp, 9);
  });

  test("the view's HP buttons can't move more than the combatant's max HP at once", () => {
    const encounter = new Encounter([combatant({ name: "Rat", hp: 4, maxHp: 4 })]);
    assert.throws(() => adjustHpInEncounter(encounter, "Rat", -5), /at most 4 either way/);
    assert.throws(() => adjustHpInEncounter(encounter, "Rat", 1.5), /whole number/);
    assert.equal(adjustHpInEncounter(encounter, "Rat", -4).hp, 0);
  });

  test("toggling a condition adds then removes it, on the sheet for a saved character", () => {
    const hero = persisted("EV Toggler");
    const encounter = new Encounter([combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 10, maxHp: 10 }), combatant({ name: "Rat" })]);
    assert.deepEqual(toggleConditionInEncounter(encounter, hero.name, "prone").conditions?.map(c => c.name), ["Prone"]);
    assert.equal(load(hero.name).hasCondition("Prone"), true);
    assert.deepEqual(toggleConditionInEncounter(encounter, hero.name, "Prone").conditions, []);
    assert.deepEqual(toggleConditionInEncounter(encounter, "Rat", "Poisoned").conditions?.map(c => c.name), ["Poisoned"]);
    assert.deepEqual(toggleConditionInEncounter(encounter, "Rat", "Poisoned").conditions, []);
  });
});

describe("startEncounter monster names", () => {
  test("refuses a guessed monster instead of silently swapping it in", () => {
    assert.throws(() => startEncounter(null, [{ name: "Wyrm", modifier: 0, monster: "dragon" }]), /closest is "Pseudodragon"/);
  });

  test("accepts the exact name in any case", () => {
    const encounter = startEncounter(null, [{ name: "Gob", modifier: 0, monster: "goblin" }]);
    assert.equal(encounter.combatants[0].monsterName, "Goblin");
  });
});

describe("audit fixes", () => {
  const goblin = (overrides: Partial<Combatant> = {}) =>
    combatant({ name: "Goblin", monsterName: "Goblin", ac: 15, hp: 7, maxHp: 7, xp: 50, ...overrides });
  const newCharacter = (name: string) => new Character({ name, abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10 });

  test("two withSavedEncounter calls started together both persist", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dnd-snap-")), "active-encounter.json");
    saveEncounterSnapshot(new Encounter([combatant({ name: "A", hp: 20, maxHp: 20 }), combatant({ name: "B" })]), file);
    let current: Encounter | null = null;
    const hit = (amount: number) =>
      withSavedEncounter(e => (current = e), () => current, async () => {
        const mine = current!;
        await new Promise(resolve => setTimeout(resolve, 5));
        mine.applyDamage("A", amount);
      }, file);
    await Promise.all([hit(3), hit(4)]);
    assert.equal(loadEncounterSnapshot(file)!.combatants.find(c => c.name === "A")!.hp, 13);
  });

  test("a fixed-damage weapon (Blowgun) adds the modifier to its number", () => {
    const hero = persisted("AF Blowgunner"); // Dex 14: +2
    mock.method(Math, "random", () => 0.99);
    const result = weaponAttack(hero, "Blowgun", 10, {});
    assert.equal(result.attack.damage?.total, 3);
  });

  describe("weaponAttack bonuses", () => {
    // In memory only: weaponAttack never loads or saves the character.
    const fighter = () => new Character({ name: "WA Fighter", abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 12 });
    const modifierOf = (c: Character, weapon: string) => weaponAttack(c, weapon, 10, {}).attack.roll.modifier; // proficiency +2, no ability mod

    test("an equipped +1 longsword doesn't boost a dagger", () => {
      const c = fighter();
      c.addItem({ name: "Longsword", slot: "weapon", attackBonus: 1, damageBonus: 1, equipped: true });
      assert.equal(modifierOf(c, "Dagger"), 2);
      assert.equal(modifierOf(c, "Longsword"), 3);
    });

    test("two equipped weapons each use their own bonus", () => {
      const c = fighter();
      c.addItem({ name: "Longsword", slot: "weapon", attackBonus: 1, equipped: true });
      c.addItem({ name: "Dagger", slot: "weapon", attackBonus: 2, equipped: true });
      assert.equal(modifierOf(c, "Longsword"), 3);
      assert.equal(modifierOf(c, "Dagger"), 4);
    });

    test("the item's own bonus wins over the catalog's: a +1 weapon counts once", () => {
      const c = fighter();
      c.addItem({ name: "Battleaxe (+1)", slot: "weapon", attackBonus: 1, damageBonus: 1, equipped: true });
      assert.equal(modifierOf(c, "battleaxe +1"), 3);
      const unslotted = fighter();
      unslotted.addItem({ name: "Longsword", attackBonus: 1, equipped: true }); // no slot: already in the every-attack sum
      assert.equal(modifierOf(unslotted, "Longsword"), 3);
    });

    test("a \"+1 Longsword\" weapon-slot item gives an attack with \"Longsword\" its +1 once", () => {
      const c = fighter();
      c.addItem({ name: "+1 Longsword", slot: "weapon", attackBonus: 1, damageBonus: 1, equipped: true });
      assert.equal(modifierOf(c, "Longsword"), 3);
    });

    test("with no inventory item the catalog's +1 applies", () => {
      mock.method(Math, "random", () => 0.5);
      const result = weaponAttack(fighter(), "Battleaxe (+1)", 10, {});
      assert.equal(result.attack.roll.modifier, 3);
      assert.equal(result.attack.damage?.flatBonus, 1);
    });

    test("an inventory Flame Tongue on a Longsword rolls 1d8 slashing", () => {
      const c = fighter();
      c.addItem({ name: "Flame Tongue", slot: "weapon", baseWeapon: "Longsword", equipped: true });
      mock.method(Math, "random", () => 0.5);
      const result = weaponAttack(c, "Flame Tongue", 10, {});
      assert.equal(result.attack.damage?.notation, "1d8"); // Longsword dice, no ability modifier
      assert.match(result.weapon, /Longsword/);
    });
  });

  test("targetCreatureType reads a monster target's type from its stat block", () => {
    const encounter = new Encounter([
      combatant({ name: "Wyrm", monsterName: "Young Red Dragon" }),
      combatant({ name: "Gob", monsterName: "Goblin" }),
      combatant({ name: "Ally" }),
    ]);
    assert.match(targetCreatureType(encounter, "Wyrm")!, /dragon/i);
    assert.doesNotMatch(targetCreatureType(encounter, "Gob")!, /dragon/i);
    assert.equal(targetCreatureType(encounter, "Ally"), undefined);
  });

  test("a vs extra rolls only against that creature type, and is listed when the type is unknown", () => {
    const parts = [{ dice: "1d6", type: "fire" }, { dice: "3d6", type: "slashing", vs: "dragon" }];
    assert.deepEqual(extrasFor(parts, "Dragon").rolled, parts);
    assert.deepEqual(extrasFor(parts, "humanoid (goblinoid)"), { rolled: [parts[0]], skipped: [] });
    assert.deepEqual(extrasFor(parts, undefined), { rolled: [parts[0]], skipped: ["3d6 vs dragon"] });
  });

  test("a saved villain on the enemy team doesn't zero the fight's XP or take a share", () => {
    const encounter = new Encounter([
      combatant({ name: "AF Hero", isPersistedCharacter: true, team: "party" }),
      combatant({ name: "AF Villain", isPersistedCharacter: true, team: "enemies" }),
      goblin({ hp: 0, team: "enemies" }),
    ]);
    const saved: string[] = [];
    const result = awardEncounterXP(encounter, newCharacter, c => saved.push(c.name), { partyMembers: ["af hero"] });
    assert.equal(result.total, 50);
    assert.deepEqual(result.survivors, ["AF Hero"]);
    assert.deepEqual(saved, ["AF Hero"]);
  });

  test("a saved villain on the enemy team is worth its input xp", () => {
    persisted("AF XP Hero");
    persisted("AF XP Villain");
    const encounter = startEncounter(null, [
      { name: "AF XP Hero", modifier: 0, team: "party" },
      { name: "AF XP Villain", modifier: 0, team: "enemies", xp: 1000 },
    ]);
    encounter.applyDamage("AF XP Villain", 100);
    const result = awardEncounterXP(encounter, newCharacter, () => {}, { partyMembers: ["AF XP Hero"] });
    assert.equal(result.total, 1000);
    assert.deepEqual(result.survivors, ["AF XP Hero"]);
  });

  test("beforeSave runs after every load and before any save", () => {
    const encounter = new Encounter([combatant({ name: "AF One", isPersistedCharacter: true }), goblin({ hp: 0 })]);
    const order: string[] = [];
    awardEncounterXP(encounter, n => (order.push(`load ${n}`), newCharacter(n)), c => order.push(`save ${c.name}`), { beforeSave: () => order.push("clear") });
    assert.deepEqual(order, ["load AF One", "clear", "save AF One"]);
  });

  test("delete guard also sees fights saved by other campaigns", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-snap-"));
    fs.mkdirSync(path.join(root, "encounters"));
    saveEncounterSnapshot(new Encounter([combatant({ name: "AF Elsewhere", isPersistedCharacter: true }), goblin()]), path.join(root, "encounters", "other.json"));
    assert.throws(() => assertNotInEncounter(null, "af elsewhere", root), /in the active encounter/);
    assert.doesNotThrow(() => assertNotInEncounter(null, "Nobody", root));
  });

  test("an explicit withinFiveFeet: false wins over the melee zone", () => {
    const encounter = new Encounter([goblin(), combatant({ name: "Orc", monsterName: "Orc", ac: 13, hp: 15, maxHp: 15, zone: "melee", conditions: [{ name: "Prone" }] })]);
    assert.equal(encounterAttack(encounter, { attacker: "Goblin", target: "Orc", action: "Scimitar", withinFiveFeet: false }).attack?.roll.mode, "disadvantage");
  });

  test("a save against a monster action honours advantage and Exhaustion, with no nat-20 auto-success", () => {
    const make = (conditions: Combatant["conditions"] = []) =>
      new Encounter([combatant({ name: "Breather", monsterName: "Adult Red Dragon", ac: 19, hp: 256, maxHp: 256 }), goblin({ hp: 200, maxHp: 200, conditions })]);
    mock.method(Math, "random", () => 0.99);
    assert.equal(encounterAttack(make(), { attacker: "Breather", target: "Goblin", action: "Fire Breath", advantage: true }).save?.roll.mode, "advantage");
    const tired = encounterAttack(make([{ name: "Exhaustion", level: 3 }]), { attacker: "Breather", target: "Goblin", action: "Fire Breath" });
    assert.equal(tired.save?.roll.modifier, -4); // Dex +2, -6 for Exhaustion 3
    assert.equal(tired.save?.success, false); // 20 - 4 = 16 vs DC 21: a nat 20 is not an automatic save
  });

  test("start_encounter refuses one saved character listed twice in different case", () => {
    persisted("AF Grog");
    assert.throws(() => startEncounter(null, [{ name: "AF Grog", modifier: 0 }, { name: "af grog", modifier: 0 }]), /listed twice/);
  });
});

describe("initiativeModifier", () => {
  test("adds Alert's proficiency bonus and subtracts 2 per Exhaustion level", () => {
    const c = new Character({ name: "Init Mod", abilityScores: { str: 10, dex: 14, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10, feats: ["Alert"] });
    assert.equal(initiativeModifier(c), 2 + 2);
    c.addCondition("Exhaustion", { level: 2 });
    assert.equal(initiativeModifier(c), 2 + 2 - 4);
  });

  test("Alert kept as a trait counts too", () => {
    const c = new Character({ name: "Init Trait", abilityScores: { str: 10, dex: 14, con: 10, int: 10, wis: 10, cha: 10 }, maxHP: 10, ac: 10, traits: [{ name: "Alert", source: "feat" }] });
    assert.equal(initiativeModifier(c), 2 + 2);
  });
});

describe("resolveCombatant: saved character vs explicit monster", () => {
  test("throws instead of silently using the saved character when a monster is named", () => {
    persisted("Fix08 Bandit");
    assert.throws(() => resolveCombatant({ name: "Fix08 Bandit", monster: "bandit" }), /saved character.*different name/);
    assert.equal(resolveCombatant({ name: "Fix08 Bandit" }).isPersistedCharacter, true);
  });

  test("a symbol-only name (no usable slug) is an ad-hoc combatant, not an error", () => {
    const c = resolveCombatant({ name: "???", hp: 5, maxHp: 5, ac: 10, modifier: 0 });
    assert.equal(c.isPersistedCharacter, false);
  });
});

describe("a saved character's own resistances", () => {
  function resistant(name: string, resistances: string[]): Character {
    const c = new Character({
      name,
      abilityScores: { str: 10, dex: 14, con: 10, int: 10, wis: 10, cha: 10 },
      maxHP: 100,
      ac: 12,
      traits: [{ name: "Warded", resistances }],
    });
    save(c);
    createdNames.push(name);
    return c;
  }
  const hero = (c: Character) => combatant({ name: c.name, isPersistedCharacter: true, ac: 12, hp: 100, maxHp: 100 });

  test("a monster's save action is resisted once, per component", () => {
    const c = resistant("Res Breath", ["fire"]);
    const encounter = new Encounter([combatant({ name: "Dragon", monsterName: "Adult Red Dragon", ac: 19, hp: 256, maxHp: 256 }), hero(c)]);
    mock.method(Math, "random", () => 0.99); // save 20 + 2 vs DC 21: half of 108 = 54, resisted 27
    const outcome = encounterAttack(encounter, { attacker: "Dragon", target: c.name, action: "Fire Breath" });
    assert.equal(outcome.damageTotal, 27);
    assert.equal(load(c.name).hp, 73); // not halved a second time
    assert.match(outcome.line, /takes 27 \(half\) \(resisted\)/);
  });

  test("a monster's attack and a saved attacker's weapon are resisted by damage type", () => {
    const c = resistant("Res Slash", ["slashing"]);
    const attacker = persisted("Res Swinger");
    const encounter = new Encounter([goblinCombatant(), hero(c), combatant({ name: attacker.name, isPersistedCharacter: true })]);
    mock.method(Math, "random", () => 0.99);
    assert.equal(encounterAttack(encounter, { attacker: "Goblin", target: c.name, action: "Scimitar" }).damageTotal, 7); // crit 14, halved
    assert.equal(encounterAttack(encounter, { attacker: attacker.name, target: c.name, weapon: "Longsword" }).damageTotal, 8); // crit 2d8 = 16, halved
    assert.equal(load(c.name).hp, 85);
  });

  test("a type the character doesn't resist is untouched", () => {
    const c = resistant("Res Cold", ["cold"]);
    const encounter = new Encounter([goblinCombatant(), hero(c)]);
    mock.method(Math, "random", () => 0.99);
    assert.equal(encounterAttack(encounter, { attacker: "Goblin", target: c.name, action: "Scimitar" }).damageTotal, 14);
  });

  test("apply_damage's damageType reads the character's resistances", () => {
    const c = resistant("Res Apply", ["fire"]);
    const encounter = new Encounter([goblinCombatant(), hero(c)]);
    assert.equal(applyEncounterDamage(encounter, c.name, 11, { damageType: "fire" }).hp, 95);
  });
});

function goblinCombatant(): Combatant {
  return combatant({ name: "Goblin", monsterName: "Goblin", ac: 15, hp: 7, maxHp: 7, xp: 50 });
}

test("looted catalog items arrive with their mechanics", () => {
  const c = persisted("Loot Catalog");
  depositLoot({ creature: "Knight", items: [{ name: "Chain Mail (+1)" }], gp: 0 } as Parameters<typeof depositLoot>[0], c, null);
  assert.deepEqual(load(c.name).inventory.map(i => [i.name, i.slot, i.acBonus]), [["Chain Mail (+1)", "armor", 1]]);
});

test("a looted spell scroll goes on the sheet under its spell", () => {
  const c = persisted("Loot Scroll");
  depositLoot({ creature: "Mage", items: [{ name: "Spell Scroll", ruleset: "2024", rarity: "Common", spell: "Sleep" }], gp: 0 }, c, null);
  assert.deepEqual(load(c.name).inventory.map(i => i.name), ["Spell Scroll: Sleep"]);
});

test("a looted trinket goes on the sheet as a plain item", () => {
  const c = persisted("Loot Trinket");
  depositLoot({ items: [{ name: "A paper crown, crushed flat", ruleset: "2024", trinket: true }], gp: 0 }, c, null);
  assert.deepEqual(load(c.name).inventory.map(i => [i.name, i.slot]), [["A paper crown, crushed flat", undefined]]);
});

test("a deposited hoard puts its coins, valuables and items on the sheet", () => {
  const c = persisted("Hoard Taker");
  const hoard = generateHoard(5, { size: "legendary" });
  depositLoot({ items: [...hoard.items, ...hoard.valuables.map(v => ({ name: v.name }))], gp: hoard.gp }, c, null);
  const saved = load(c.name);
  assert.equal(saved.gold, hoard.gp);
  const names = saved.inventory.map(i => i.name);
  for (const v of hoard.valuables) assert.ok(names.includes(v.name), v.name);
  for (const item of hoard.items) assert.ok(names.includes(inventoryName(item)), item.name);
  assert.ok(hoard.valuables.length > 0 && hoard.items.length > 0);
});

describe("fight spoils", () => {
  // One level-1 hero: thresholds 25/50/75/100, and one foe counts x1.5 for a party of one.
  const fight = (hero: Character, foeXP: number, foeHp = 0) =>
    new Encounter([combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 10, maxHp: 10 }), combatant({ name: "Foe", hp: foeHp, xp: foeXP })]);

  test("the fight's difficulty picks the hoard size", () => {
    const hero = persisted("Spoils Sizer");
    for (const [xp, difficulty, size] of [[10, "trivial", null], [20, "easy", null], [40, "medium", "pocket"], [50, "hard", "stash"], [100, "deadly", "hoard"]] as const) {
      const spoils = rollFightSpoils(fight(hero, xp));
      assert.equal(spoils.difficulty, difficulty);
      assert.equal(spoils.size, size);
      assert.equal(spoils.hoard?.size, size ?? undefined);
    }
  });

  test("no spoils when nothing was defeated or no saved character fought", () => {
    const hero = persisted("Spoils Idle");
    assert.deepEqual(rollFightSpoils(fight(hero, 100, 5)), { size: null, reason: "no foe was defeated" });
    assert.equal(rollFightSpoils(new Encounter([combatant({ name: "Foe", hp: 0, xp: 100 })])).reason, "no saved party character fought");
  });

  test("spoilsTo takes the hoard after the XP is paid, keeping it", () => {
    const hero = persisted("Spoils Taker");
    const result = endEncounterRewards(fight(hero, 100), { spoils: true, spoilsTo: hero.name });
    const hoard = result.spoils!.hoard!;
    const saved = load(hero.name);
    assert.equal(saved.xp, 100);
    assert.equal(saved.gold, hoard.gp);
    const names = saved.inventory.map(i => i.name);
    for (const v of hoard.valuables) assert.ok(names.includes(v.name), v.name);
    for (const item of hoard.items) assert.ok(names.includes(inventoryName(item)), item.name);
  });

  test("a misspelled spoilsTo throws before any XP is paid or the fight is cleared", () => {
    const hero = persisted("Spoils Typo");
    let cleared = false;
    assert.throws(() => endEncounterRewards(fight(hero, 100), { spoils: true, spoilsTo: "Spoils Tpyo", beforeSave: () => (cleared = true) }), /does not exist/);
    assert.equal(cleared, false);
    assert.equal(load(hero.name).xp, 0);
  });
});

describe("turn order and action economy", () => {
  const fight = () =>
    new Encounter([
      combatant({ name: "Owlbear", monsterName: "Owlbear", initiative: 20, ac: 13, hp: 59, maxHp: 59 }),
      combatant({ name: "Rat", monsterName: "Giant Rat", initiative: 10, ac: 10, hp: 50, maxHp: 50 }),
    ]);

  test("off its turn a combatant may only use its reaction, once a round", () => {
    const encounter = fight();
    assert.throws(() => attackOnTurn(encounter, { attacker: "Rat", target: "Owlbear", action: "Bite" }), /Owlbear's turn/);
    attackOnTurn(encounter, { attacker: "Rat", target: "Owlbear", action: "Bite", asReaction: true });
    assert.throws(() => attackOnTurn(encounter, { attacker: "Rat", target: "Owlbear", action: "Bite", asReaction: true }), /reaction/);
  });

  test("a Multiattack action allows its attacks, then refuses; next turn resets", () => {
    const encounter = fight();
    assert.equal(attacksPerAction(encounter.combatantNamed("Owlbear")), 2);
    attackOnTurn(encounter, { attacker: "Owlbear", target: "Rat", action: "Beak" });
    attackOnTurn(encounter, { attacker: "Owlbear", target: "Rat", action: "Claws" });
    assert.throws(() => attackOnTurn(encounter, { attacker: "Owlbear", target: "Rat", action: "Claws" }), /already used its action/);
    encounter.nextTurn();
    encounter.nextTurn();
    attackOnTurn(encounter, { attacker: "Owlbear", target: "Rat", action: "Beak" });
  });

  test("a refused attack spends nothing; dmOverride skips the check", () => {
    const encounter = fight();
    assert.throws(() => attackOnTurn(encounter, { attacker: "Owlbear", target: "Nobody", action: "Beak" }), /not found/);
    assert.equal(encounter.combatantNamed("Owlbear").turnState, undefined);
    attackOnTurn(encounter, { attacker: "Rat", target: "Owlbear", action: "Bite", dmOverride: "readied action" });
    assert.equal(encounter.combatantNamed("Rat").turnState, undefined);
  });

  test("a breath weapon is one action across every target, and uses up the Attack action", () => {
    const encounter = new Encounter([
      combatant({ name: "Dragon", monsterName: "Adult Red Dragon", initiative: 30, hp: 256, maxHp: 256 }),
      ...["A", "B", "C", "D"].map(name => combatant({ name, monsterName: "Giant Rat", hp: 200, maxHp: 200 })),
    ]);
    for (const target of ["A", "B", "C", "D"]) attackOnTurn(encounter, { attacker: "Dragon", target, action: "Fire Breath" });
    assert.throws(() => attackOnTurn(encounter, { attacker: "Dragon", target: "A", action: "Claw" }), /already used its action/);
  });

  test("a 1/day action is refused once used this fight, and the count survives a snapshot", () => {
    const encounter = new Encounter([
      combatant({ name: "Vrock", monsterName: "Vrock", initiative: 20, hp: 104, maxHp: 104 }),
      combatant({ name: "Gob", monsterName: "Goblin", initiative: 1, hp: 500, maxHp: 500 }),
    ]);
    attackOnTurn(encounter, { attacker: "Vrock", target: "Gob", action: "Stunning Screech" });
    endTurn(encounter);
    endTurn(encounter);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dnd-uses-")), "active-encounter.json");
    saveEncounterSnapshot(encounter, file);
    const restored = loadEncounterSnapshot(file)!;
    assert.deepEqual(restored.combatantNamed("Vrock").uses, { "Stunning Screech": 1 });
    assert.throws(() => attackOnTurn(restored, { attacker: "Vrock", target: "Gob", action: "Stunning Screech" }), /none left/);
  });

  test("a used breath weapon waits for its recharge roll at the start of the monster's turn", () => {
    const encounter = new Encounter([
      combatant({ name: "Wyrm", monsterName: "Adult Red Dragon", initiative: 30, hp: 256, maxHp: 256 }),
      combatant({ name: "Mouse", monsterName: "Giant Rat", initiative: 1, hp: 500, maxHp: 500 }),
    ]);
    attackOnTurn(encounter, { attacker: "Wyrm", target: "Mouse", action: "Fire Breath" });
    assert.deepEqual(encounter.combatantNamed("Wyrm").recharging, ["Fire Breath"]);
    endTurn(encounter);
    const low = mock.method(Math, "random", () => 0); // d6 = 1: not recharged
    try {
      assert.match(endTurn(encounter).join(), /recharge: d6 1 → not yet/);
    } finally {
      low.mock.restore();
    }
    assert.throws(() => attackOnTurn(encounter, { attacker: "Wyrm", target: "Mouse", action: "Fire Breath" }), /hasn't recharged/);
    endTurn(encounter);
    const high = mock.method(Math, "random", () => 0.99); // d6 = 6: recharged
    try {
      endTurn(encounter);
    } finally {
      high.mock.restore();
    }
    assert.equal(encounter.combatantNamed("Wyrm").recharging, undefined);
    attackOnTurn(encounter, { attacker: "Wyrm", target: "Mouse", action: "Fire Breath" });
  });

  test("checkTurnCost covers bonus actions, and a saved Fighter gets Extra Attack at 5", () => {
    const encounter = fight();
    checkTurnCost(encounter, "Owlbear", "bonus")();
    assert.throws(() => checkTurnCost(encounter, "Owlbear", "bonus"), /bonus action/);
    const fighter = persisted("Turn Fighter");
    fighter.characterClass = "Fighter";
    fighter.level = 5;
    save(fighter);
    assert.equal(attacksPerAction(combatant({ name: "Turn Fighter", isPersistedCharacter: true })), 2);
    assert.equal(attacksPerAction(combatant({ name: "Ad hoc" })), 1);
    assert.equal(attacksPerAction(encounter.combatantNamed("Rat")), 1);
  });
});

describe("traits limited to one kind of weapon attack", () => {
  test("Archery adds +2 to a longbow, but not to a shortsword or a spell attack", () => {
    const archer = new Character({ name: "Archery Test", abilityScores: { str: 10, dex: 16, con: 12, int: 10, wis: 12, cha: 8 }, maxHP: 20, ac: 14, level: 3, proficiencyBonus: 2 });
    archer.addTrait({ name: "Fighting Style: Archery", attackBonus: 2, appliesTo: "ranged weapon" });
    assert.equal(archer.equipmentAttackBonus("ranged weapon"), 2);
    assert.equal(archer.equipmentAttackBonus("melee weapon"), 0);
    assert.equal(archer.equipmentAttackBonus(), 0);
    assert.equal(weaponAttack(archer, "Longbow", 10, {}).attack.roll.modifier, 3 + 2 + 2);
    assert.equal(weaponAttack(archer, "Shortsword", 10, {}).attack.roll.modifier, 3 + 2);
  });
});

describe("weapon mastery", () => {
  afterEach(() => mock.restoreAll());
  const fighter = () => new Character({ name: "Mastery Test", abilityScores: { str: 16, dex: 12, con: 14, int: 10, wis: 10, cha: 8 }, maxHP: 30, ac: 16, level: 3, proficiencyBonus: 2 });

  test("a mastered weapon names its effect on a hit, with Topple's DC", () => {
    mock.method(Math, "random", () => 0.5);
    const c = fighter();
    setWeaponMasteries(c, ["Battleaxe"]);
    assert.match(weaponAttack(c, "Battleaxe", 5, {}).mastery ?? "", /^Topple: .*DC 13/);
    assert.equal(weaponAttack(c, "Longsword", 5, {}).mastery, undefined);
  });

  test("Graze deals the ability modifier on a miss", () => {
    mock.method(Math, "random", () => 0.5);
    const c = fighter();
    setWeaponMasteries(c, ["Greatsword"]);
    const result = weaponAttack(c, "Greatsword", 30, {});
    assert.equal(result.attack.hit, false);
    assert.equal(result.damageTotal, 3);
    assert.match(result.line, /Graze: 3 slashing/);
  });

  test("Graze on a resistant and vulnerable target halves, then doubles", () => {
    mock.method(Math, "random", () => 0.5);
    const c = fighter();
    setWeaponMasteries(c, ["Greatsword"]);
    assert.equal(weaponAttack(c, "Greatsword", 30, { resistant: true, vulnerable: true }).damageTotal, 2);
  });

  test("a magic weapon is stored as its base weapon", () => {
    const c = fighter();
    assert.deepEqual(setWeaponMasteries(c, ["Longsword (+1)"]), [{ weapon: "Longsword", mastery: "Sap" }]);
    assert.deepEqual(c.weaponMasteries, ["Longsword"]);
  });
});

describe("apply_damage/heal/add_condition/remove_condition routing", () => {
  const goblin = () => combatant({ name: "Goblin", monsterName: "Goblin", ac: 15, hp: 7, maxHp: 7 });

  test("an ad-hoc combatant changes in the fight only", () => {
    const encounter = new Encounter([goblin()]);
    assert.equal(applyDamage(encounter, "Goblin", 3).line, "Goblin: 4/7 HP");
    assert.equal(applyDamage(encounter, "Goblin", 3).data.version, encounter.version);
    assert.equal(healTarget(encounter, "Goblin", 2).data.hp, 3);
    assert.deepEqual(changeCondition(encounter, "Goblin", "poisoned", { add: true, roundsRemaining: 2 }).data, { name: "Goblin", conditions: [{ name: "Poisoned", roundsRemaining: 2 }] });
    assert.deepEqual(changeCondition(encounter, "Goblin", "Poisoned", { add: false }).data.conditions, []);
  });

  test("a saved character in the fight goes through the sheet and the fight both", () => {
    const hero = persisted("RT Fighter");
    const encounter = new Encounter([goblin(), combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 10, maxHp: 10 })]);
    const hit = applyDamage(encounter, hero.name, 4);
    assert.equal(hit.data.combatOver, false);
    assert.equal(load(hero.name).hp, 6);
    assert.equal(encounter.combatantNamed(hero.name).hp, 6);
    healTarget(encounter, hero.name, 1);
    assert.equal(load(hero.name).hp, 7);
    changeCondition(encounter, hero.name, "Prone", { add: true });
    assert.ok(load(hero.name).hasCondition("Prone"));
    assert.deepEqual(encounter.combatantNamed(hero.name).conditions, [{ name: "Prone" }]);
    changeCondition(encounter, hero.name, "Prone", { add: false });
    assert.equal(load(hero.name).hasCondition("Prone"), false);
  });

  test("a saved character outside the fight, or with no fight, changes on the sheet only", () => {
    const hero = persisted("RT Bystander");
    hero.traits.push({ name: "Fire Ward", description: "", resistances: ["fire"] } as never);
    save(hero);
    const encounter = new Encounter([goblin()]);
    const hit = applyDamage(encounter, hero.name, 6, { damageType: "fire" });
    assert.match(hit.line, /^RT Bystander: 7\/10 HP.*\(fire resisted: Fire Ward\)$/);
    assert.deepEqual(Object.keys(hit.data).sort(), ["deathSaveFailures", "hp", "isDead", "maxHP", "name", "resistedBy", "tempHP"]);
    assert.equal(healTarget(null, hero.name, 2).data.hp, 9);
    assert.deepEqual(changeCondition(null, hero.name, "Exhaustion", { add: true, level: 2 }).data.conditions, [{ name: "Exhaustion", level: 2 }]);
    assert.deepEqual(changeCondition(null, hero.name, "Exhaustion", { add: false, levels: 1 }).data.conditions, [{ name: "Exhaustion", level: 1 }]);
    assert.equal(encounter.combatantNamed("Goblin").hp, 7);
  });

  test("a name that's neither a combatant nor a saved character gets the fight's suggestion", () => {
    const encounter = new Encounter([goblin()]);
    assert.throws(() => applyDamage(encounter, "Gobblin", 1), /Did you mean "Goblin"/);
    assert.throws(() => healTarget(null, "RT Nobody", 1), /does not exist/);
  });
});

describe("loot_creature target all", () => {
  test("searches every downed, unsearched creature once, skipping the standing and the searched", () => {
    const hero = persisted("LA Hero");
    const encounter = new Encounter([
      combatant({ name: "Goblin 1", monsterName: "Goblin", ac: 15, hp: 0, maxHp: 7 }),
      combatant({ name: "Goblin 2", monsterName: "Goblin", ac: 15, hp: 0, maxHp: 7, looted: true }),
      combatant({ name: "Goblin 3", monsterName: "Goblin", ac: 15, hp: 0, maxHp: 7 }),
      combatant({ name: "Goblin 4", monsterName: "Goblin", ac: 15, hp: 2, maxHp: 7 }),
      combatant({ name: hero.name, isPersistedCharacter: true, ac: 12, hp: 0, maxHp: 10 }),
    ]);
    mock.method(Math, "random", () => 0.99);
    const bodies = lootAllCombatants(encounter, hero.name);
    assert.deepEqual(bodies.map(b => b.creature), ["Goblin 1", "Goblin 3"]);
    assert.equal(load(hero.name).gold, 6);
    assert.throws(() => lootAllCombatants(encounter), /No downed, unsearched creature/);
  });

  test("a misspelled looter is refused before any body is searched", () => {
    const encounter = new Encounter([combatant({ name: "Goblin", monsterName: "Goblin", ac: 15, hp: 0, maxHp: 7 })]);
    assert.throws(() => lootAllCombatants(encounter, "LA Nobody"), /does not exist/);
    assert.equal(encounter.combatantNamed("Goblin").looted, undefined);
  });
});

describe("start_encounter fromCheck and end_encounter notes", () => {
  test("the check's group becomes numbered enemies; a single creature keeps its name", () => {
    assert.deepEqual(checkFightCombatants({ monster: "Wolf", count: 2 }).map(c => [c.name, c.monster, c.team]), [["Wolf 1", "Wolf", "enemies"], ["Wolf 2", "Wolf", "enemies"]]);
    assert.deepEqual(checkFightCombatants({ monster: "Ogre", count: 1 }).map(c => c.name), ["Ogre"]);
    assert.throws(() => checkFightCombatants(undefined), /No encounter_check fight is waiting/);
    assert.equal(startEncounter(null, checkFightCombatants({ monster: "Goblin", count: 3 })).combatants.length, 3);
  });

  test("chaosDelta stays within 1-9 and logText lands in the log", () => {
    const campaign = new Campaign({ name: "Notes" });
    assert.deepEqual(endEncounterNotes(campaign, {}), {});
    assert.deepEqual(endEncounterNotes(campaign, { chaosDelta: 1, logText: "They held the ford." }), { chaos: 6, previousChaos: 5 });
    assert.equal(campaign.log.at(-1)!.text, "They held the ford.");
    campaign.setChaos(9);
    assert.equal(endEncounterNotes(campaign, { chaosDelta: 1 }).chaos, 9);
    campaign.setChaos(1);
    assert.equal(endEncounterNotes(campaign, { chaosDelta: -1 }).chaos, 1);
  });
});
