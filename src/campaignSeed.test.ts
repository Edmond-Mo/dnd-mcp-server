import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  dedupeByName,
  listCampaignSeeds,
  loadCampaignSeed,
  randomCampaignSeed,
  randomCampaignSeeds,
  rollBBEGForSeed,
  rollCampaignSeed,
  bbegFitsSeed,
  secretText,
  seedComplications,
  seedVillains,
  findSeed,
  findSeedPreview,
  levelRangeForCR,
  villainArc,
  CAMPAIGN_TONES,
} from "./campaignSeed.js";
import { loreFind } from "./catalog.js";
import { assertWanderers } from "./randomTables.js";
import { mcguffinTables } from "./mcguffin.js";
import { findBBEG, findQuestHook, listBBEGs, listLocations, listNPCs, listQuestHooks } from "./lore.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

interface RawSeed {
  id: string;
  teaser: string;
  currentSummary: string;
  startingLocations: string[];
  bbeg: string;
  pcHooks: string[];
  incitingIncidents: string[];
  settingSecrets: { text: string; clues: string[] }[];
  tone: string;
  openingLeads: string[];
  levelRange: [number, number];
  companion?: { name: string; statBlock: string };
}
const rawSeeds = (): RawSeed[] => JSON.parse(fs.readFileSync(path.join(root, "campaign-seeds.json"), "utf-8"));

describe("dedupeByName", () => {
  test("keeps the first occurrence and drops later items with the same name", () => {
    const result = dedupeByName([
      { name: "A", tag: 1 },
      { name: "B", tag: 2 },
      { name: "A", tag: 3 },
    ]);
    assert.deepEqual(result, [
      { name: "A", tag: 1 },
      { name: "B", tag: 2 },
    ]);
  });

  test("leaves a list with no duplicate names untouched", () => {
    const result = dedupeByName([{ name: "A" }, { name: "B" }]);
    assert.deepEqual(result, [{ name: "A" }, { name: "B" }]);
  });

  test("handles an empty list", () => {
    assert.deepEqual(dedupeByName([]), []);
  });
});

describe("listCampaignSeeds", () => {
  test("returns the full seeded gallery as id + teaser", () => {
    const seeds = listCampaignSeeds();
    assert.ok(seeds.length > 0);
    for (const seed of seeds) {
      assert.equal(typeof seed.id, "string");
      assert.equal(typeof seed.teaser, "string");
    }
  });
});

describe("loadCampaignSeed", () => {
  test("composes a full premise from a seed's default BBEG", () => {
    const seed = loadCampaignSeed("blackthorns-secret");
    assert.equal(typeof seed.currentSummary, "string");
    assert.ok(seed.quests && seed.quests.length > 0);
    assert.ok(seed.npcs && seed.npcs.length > 0);
    assert.ok(seed.locations && seed.locations.length > 0);

    const bbegNPC = seed.npcs!.find(npc => npc.name === "Lord Varnas Kell");
    assert.ok(bbegNPC);
    assert.equal(bbegNPC!.statBlock, "vampire-vampire");

    const quest = seed.quests!.find(q => q.name === "Blackthorn's Secret");
    assert.ok(quest);
    assert.ok(quest!.escalationStages && quest!.escalationStages.length > 0);
    assert.equal(quest!.escalationStage, 1);
  });

  test("the villain's public motive is its motive; the secrets are the setting's, then the villain's, then its true goal, all unrevealed", () => {
    const raw = rawSeeds().find(s => s.id === "blackthorns-secret")!;
    const { trueGoal, motive, minions, secrets } = findBBEG(raw.bbeg);
    const seed = loadCampaignSeed("blackthorns-secret");
    assert.equal(seed.npcs!.find(npc => npc.name === raw.bbeg)!.motive, motive);
    assert.notEqual(motive, trueGoal);
    for (const name of minions) assert.ok(seed.npcs!.find(npc => npc.name === name)!.motive, `${name} carries a motive`);
    assert.deepEqual(seed.secrets!.map(s => s.text), [...raw.settingSecrets.map(secretText), ...(secrets ?? []).map(secretText), trueGoal]);
    assert.match(seed.secrets![0].text, / Clues: [^;]+; [^;]+; [^;]+\.$/);
    assert.ok(seed.secrets!.every(s => !s.revealed));
  });

  test("the quest notes keep the hook's notes and add the PC's way in, the opening leads and the level range", () => {
    const raw = rawSeeds().find(s => s.id === "blackthorns-secret")!;
    const notes = loadCampaignSeed("blackthorns-secret").quests![0].notes;
    assert.ok(notes.includes(findQuestHook(findBBEG(raw.bbeg).hook).notes!));
    assert.ok(notes.includes(raw.pcHooks[0]));
    raw.openingLeads.forEach(lead => assert.ok(notes.includes(lead), lead));
    assert.ok(notes.includes(`${raw.levelRange[0]}-${raw.levelRange[1]}`));
    assert.ok(!notes.includes("If unchecked"), "the escalation stages already hold the track");
  });

  test("the first log entry holds the premise, the pitch, the tone and the opening scene", () => {
    const raw = rawSeeds().find(s => s.id === "blackthorns-secret")!;
    const { log } = loadCampaignSeed("blackthorns-secret");
    assert.equal(log!.length, 1);
    for (const part of [raw.currentSummary, raw.teaser, "gothic-horror", raw.incitingIncidents[0]]) {
      assert.ok(log![0].text.includes(part), part);
    }
    assert.ok(!Number.isNaN(Date.parse(log![0].timestamp)));
  });

  test("a seed's companion joins as a friendly NPC with its stat block", () => {
    const raw = rawSeeds().find(s => s.companion)!;
    const companion = loadCampaignSeed(raw.id).npcs!.find(npc => npc.name === raw.companion!.name)!;
    assert.equal(companion.disposition, "friendly");
    assert.equal(companion.statBlock, raw.companion!.statBlock);
  });

  test("under bbegOverride the setting secrets stay and the new villain brings its own, and its track starts at stage 1", () => {
    const seed = loadCampaignSeed("zombie-apocalypse", "Ashkar Vell");
    const raw = rawSeeds().find(s => s.id === "zombie-apocalypse")!;
    const ashkar = findBBEG("Ashkar Vell");
    assert.deepEqual(seed.secrets!.map(s => s.text), [...raw.settingSecrets.map(secretText), ...(ashkar.secrets ?? []).map(secretText), ashkar.trueGoal]);
    assert.equal(seed.quests![0].escalationStage, 1);
  });

  test("the seed's villain quest is a villain threat with the seed's level range", () => {
    const raw = rawSeeds().find(s => s.id === "zombie-apocalypse")!;
    const quest = loadCampaignSeed("zombie-apocalypse").quests![0];
    assert.equal(quest.escalationStage, 1);
    assert.equal(quest.kind, "villain");
    assert.deepEqual(quest.levelRange, raw.levelRange);
  });

  test("a villain arc on its own takes its level range from the villain's CR; a calamity gets none", () => {
    assert.deepEqual(villainArc(findBBEG("Ashkar Vell")).quest.levelRange, [9, 13]);
    assert.deepEqual(levelRangeForCR(0.125), [1, 4]);
    assert.deepEqual(levelRangeForCR(30), [16, 20]);
    assert.equal(villainArc(findBBEG("The Deep That Waits")).quest.levelRange, undefined);
    assert.equal(villainArc(findBBEG("Ashkar Vell")).quest.kind, "villain");
  });

    test("the views used while pitching a seed to the player leave out its secrets", () => {
    for (const view of [loreFind("campaign_seed", "blackthorns-secret"), randomCampaignSeed(), ...randomCampaignSeeds(5)]) {
      assert.ok(!/secrets|Clues/i.test(JSON.stringify(view)));
    }
  });

  test("bbegOverride slots a different BBEG into the seed's setting", () => {
    const seed = loadCampaignSeed("blackthorns-secret", "Ashkar Vell");
    assert.ok(seed.npcs!.some(npc => npc.name === "Ashkar Vell"));
    assert.ok(!seed.npcs!.some(npc => npc.name === "Lord Varnas Kell"));

    const quest = seed.quests!.find(q => q.name === "Blood Money");
    assert.ok(quest);
  });

  test("pulls in the BBEG's minions and tied locations alongside the seed's own", () => {
    const seed = loadCampaignSeed("the-generous-lord");
    assert.ok(seed.npcs!.some(npc => npc.name === "Silas Crook"));
    assert.ok(seed.locations!.some(loc => loc.name === "The Rusty Anchor"));
    assert.ok(seed.locations!.some(loc => loc.name === "The Shattered Vault"));
  });

  test("throws for an unknown seed id", () => {
    assert.throws(() => loadCampaignSeed("nonexistent"), /not found/);
  });
});

describe("tones", () => {
  test("every BBEG in lore/bbegs.json has a tone value from CAMPAIGN_TONES", () => {
    for (const bbeg of listBBEGs()) {
      assert.ok(bbeg.tone, `${bbeg.name} has no tone`);
      assert.ok(
        (CAMPAIGN_TONES as readonly string[]).includes(bbeg.tone!),
        `${bbeg.name}'s tone "${bbeg.tone}" isn't in CAMPAIGN_TONES`,
      );
    }
  });

  test("every seed in campaign-seeds.json has a tone value from CAMPAIGN_TONES", () => {
    const seedsFile = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "../campaign-seeds.json",
    );
    const seeds = JSON.parse(fs.readFileSync(seedsFile, "utf-8")) as { id: string; tone?: string }[];
    for (const seed of seeds) {
      assert.ok(seed.tone, `${seed.id} has no tone`);
      assert.ok(
        (CAMPAIGN_TONES as readonly string[]).includes(seed.tone!),
        `${seed.id}'s tone "${seed.tone}" isn't in CAMPAIGN_TONES`,
      );
    }
  });
});

describe("lore references", () => {
  // find* falls back to fuzzy matching, so a typo'd reference would silently load the wrong entry -- pin exact names.
  test("every seed's and BBEG's lore references resolve by exact name", () => {
    const seeds = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../campaign-seeds.json"), "utf-8")) as {
      id: string; bbeg: string; startingLocations: string[];
    }[];
    const bbegs = listBBEGs();
    const names = (items: { name: string }[]) => new Set(items.map(i => i.name));
    const npcs = names(listNPCs()), locations = names(listLocations()), hooks = names(listQuestHooks()), bbegNames = names(bbegs);
    const missing: string[] = [];
    const need = (set: Set<string>, name: string, where: string) => { if (!set.has(name)) missing.push(`${where}: "${name}"`); };
    for (const seed of seeds) {
      need(bbegNames, seed.bbeg, `seed ${seed.id} bbeg`);
      seed.startingLocations.forEach(l => need(locations, l, `seed ${seed.id} startingLocation`));
    }
    for (const bbeg of bbegs) {
      need(hooks, bbeg.hook, `bbeg ${bbeg.name} hook`);
      bbeg.minions.forEach(m => need(npcs, m, `bbeg ${bbeg.name} minion`));
      bbeg.tiedLocations.forEach(l => need(locations, l, `bbeg ${bbeg.name} tiedLocation`));
    }
    assert.deepEqual(missing, []);
  });
});

describe("seed content", () => {
  const seeds = rawSeeds();
  const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);
  // Titles and place words in villain names that a teaser may use without naming the villain.
  const NOT_NAMES = new Set("lord lady captain magistrate duchess chancellor baroness high regent archmage archivist ringmaster magus general prelate pharaoh sultan warden whoever need unmade undying sovereign court that walks waits deep fallen mind star sleepless rootbound withering collector glass threshold iron oni bladed coin undercity knife".split(" "));

  test("every seed has three or four PC hooks, two or three opening scenes, at least three secrets, two or three leads and a level range", () => {
    for (const seed of seeds) {
      assert.ok(seed.pcHooks?.length >= 3 && seed.pcHooks.length <= 4 && seed.pcHooks.every(h => h.trim()), `${seed.id} pcHooks`);
      assert.ok(seed.incitingIncidents?.length >= 2 && seed.incitingIncidents.length <= 3 && seed.incitingIncidents.every(i => i.trim()), `${seed.id} openings`);
      assert.ok(seed.settingSecrets?.length >= 3, `${seed.id} settingSecrets`);
      assert.ok(seed.openingLeads?.length >= 2 && seed.openingLeads.length <= 3, `${seed.id} leads`);
      const [min, max] = seed.levelRange ?? [];
      assert.ok(Number.isInteger(min) && Number.isInteger(max) && min >= 1 && min <= max && max <= 20, `${seed.id} levelRange`);
    }
  });

  const nameWords = (name: string) => [...words(name)].filter(w => w.length >= 4 && !NOT_NAMES.has(w));

  test("a seed that can roll more than one villain names none of them, or their lieutenants, in its setting secrets", () => {
    const people = listBBEGs().flatMap(b => [b.name, ...b.minions]);
    const hits = seeds.filter(s => seedVillains(s.id).length > 1).flatMap(s => findSeed(s.id).settingSecrets.flatMap(secret => {
      const text = words(`${secret.text} ${secret.clues.join(" ")}`);
      return people.filter(name => nameWords(name).some(w => text.has(w))).map(name => `${s.id}: ${name}`);
    }));
    assert.deepEqual(hits, []);
  });

  test("a teaser never names the default villain", () => {
    const named: string[] = [];
    for (const seed of seeds) {
      const hits = nameWords(seed.bbeg).filter(w => words(seed.teaser).has(w));
      if (hits.length) named.push(`${seed.id}: ${hits.join(", ")}`);
    }
    assert.deepEqual(named, []);
  });

  test("a setting secret (or its clues) names no villain and no villain's lieutenant, since any fitting villain may be rolled", () => {
    const villains = listBBEGs().map(b => ({ name: b.name, words: nameWords(b.name) }));
    const lieutenants = listBBEGs().flatMap(b => b.minions);
    const named: string[] = [];
    for (const seed of seeds) {
      const text = seed.settingSecrets.map(s => [s.text, ...s.clues].join(" ")).join(" ");
      for (const v of villains) if (v.words.some(w => words(text).has(w))) named.push(`${seed.id}: ${v.name}`);
      for (const m of lieutenants) if (text.includes(m)) named.push(`${seed.id}: ${m}`);
    }
    assert.deepEqual(named, []);
  });

  test("every setting secret and every villain secret has exactly three non-empty clues, in a form the brief can strip", () => {
    const all = [
      ...seeds.flatMap(s => s.settingSecrets.map(x => ({ where: s.id, ...x }))),
      ...listBBEGs().flatMap(b => (b.secrets ?? []).map(x => ({ where: b.name, ...x }))),
    ];
    const bad = all.filter(s =>
      s.clues?.length !== 3 || s.clues.some(c => !c.trim() || c.includes(";")) || !s.text.trim() || s.text.includes("Clues:"));
    assert.deepEqual(bad.map(s => `${s.where}: ${s.text}`), []);
  });

  test("every villainPool name is a real villain, not the default, and fits the seed's tone and CR", () => {
    const bad = seeds.flatMap(s => (findSeed(s.id).villainPool ?? [])
      .filter(name => name === s.bbeg || !listBBEGs().some(b => b.name === name && bbegFitsSeed(findSeed(s.id), b)))
      .map(name => `${s.id}: ${name}`));
    assert.deepEqual(bad, []);
  });

  test("every lore location a villain's escalation names is one of its tiedLocations", () => {
    // A leading "The" is dropped so "the Sundered Bridge's" still matches "The Sundered Bridge".
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const missing = listBBEGs().flatMap(b => listLocations()
      .filter(l => new RegExp(`\\b${escape(l.name.replace(/^The /, ""))}\\b`).test(b.escalation.join(" ")) && !b.tiedLocations.includes(l.name))
      .map(l => `${b.name}: ${l.name}`));
    assert.deepEqual(missing, []);
  });

  test("a setting or villain secret adds something the villain's true goal (already seeded as a secret) doesn't say", () => {
    const STOP = new Set("about after again their there these those which while would could should every other being where still since never someone something anyone nobody people years before under along night nights first three until whose seems whole".split(" "));
    const content = (text: string) => [...words(text)].filter(w => w.length >= 5 && !STOP.has(w));
    const repeats: string[] = [];
    const check = (goalText: string, texts: string[], where: string) => {
      const goal = new Set(content(goalText));
      for (const secret of texts) {
        const own = content(secret);
        if (own.filter(w => goal.has(w)).length / Math.max(1, own.length) > 0.55) repeats.push(`${where}: ${secret}`);
      }
    };
    for (const seed of seeds) check(findBBEG(seed.bbeg).trueGoal, seed.settingSecrets.map(s => s.text), seed.id);
    for (const b of listBBEGs()) check(b.trueGoal, (b.secrets ?? []).map(s => s.text), b.name);
    assert.deepEqual(repeats, []);
  });

    test("at most two seeds share a starting location", () => {
    const counts = new Map<string, number>();
    seeds.flatMap(s => s.startingLocations).forEach(l => counts.set(l, (counts.get(l) ?? 0) + 1));
    assert.deepEqual([...counts].filter(([, n]) => n > 2), []);
  });

  test("openings, leads and summaries give the PC no family, friend or contact, since any hook may be the one rolled", () => {
    const hits = seeds.flatMap(s => [...s.incitingIncidents, ...s.openingLeads, s.currentSummary, s.teaser].flatMap(text =>
      [...text.matchAll(/\byour (sister|brother|sibling|mother|father|grandmother|grandfather|aunt|uncle|niece|nephew|cousin|friend|family|mentor|contact)\b/gi)]
        .map(m => `${s.id}: ${m[0]}`)));
    assert.deepEqual(hits, []);
  });

  test("every PC hook is an offer or a question, never a fact about the hero", () => {
    const OFFER = /^(Perhaps|Maybe|What if)\b/;
    const bad = seeds.flatMap(s => s.pcHooks.filter(h => !OFFER.test(h) && !h.trim().endsWith("?")).map(h => `${s.id}: ${h}`));
    assert.deepEqual(bad, []);
  });

  test("seeds speak to one player, and summaries don't share an opening", () => {
    assert.deepEqual(seeds.filter(s => /\bthe party\b/i.test(JSON.stringify(s))).map(s => s.id), []);
    const openings = new Map<string, number>();
    seeds.forEach(s => {
      const opening = s.currentSummary.split(/\s+/).slice(0, 2).join(" ").toLowerCase();
      openings.set(opening, (openings.get(opening) ?? 0) + 1);
    });
    assert.deepEqual([...openings].filter(([, n]) => n > 2), []);
  });

  test("a villain meant to be faced is at most 5 CR above the top of the seed's level range (calamities are sealed or survived, not fought)", () => {
    const tooStrong: string[] = [];
    for (const seed of seeds) {
      const bbeg = findBBEG(seed.bbeg);
      const { challenge_rating: cr } = JSON.parse(fs.readFileSync(path.join(root, "srd/monsters", `${bbeg.statBlock}.json`), "utf-8"));
      if (bbeg.archetype !== "calamity" && cr > seed.levelRange[1] + 5) tooStrong.push(`${seed.id}: CR ${cr} vs level ${seed.levelRange[1]}`);
    }
    assert.deepEqual(tooStrong, []);
  });

  test("every companion's stat block is an SRD monster, by exact index", () => {
    for (const seed of seeds.filter(s => s.companion)) {
      assert.ok(fs.existsSync(path.join(root, "srd/monsters", `${seed.companion!.statBlock}.json`)), seed.id);
    }
  });

  test("the default villain's quest hook shares a word with the seed's own text, so it belongs to this premise", () => {
    const STOP = new Set("about after again their there these those which while would could should every other being where still since never someone something anyone nobody people years before under along night nights first three until whose seems whole that this with from have been into what when they them than then were your will only just like more most some such over also each very good hook ties".split(" "));
    const content = (text: string) => new Set([...words(text)].filter(w => w.length >= 4 && !STOP.has(w)));
    const unrelated: string[] = [];
    for (const seed of seeds) {
      const hook = findQuestHook(findBBEG(seed.bbeg).hook);
      const hookWords = content(`${hook.name} ${hook.description} ${hook.notes ?? ""}`);
      const seedWords = content([seed.teaser, seed.currentSummary, ...seed.incitingIncidents, ...seed.pcHooks, ...seed.openingLeads].join(" "));
      if (![...hookWords].some(w => seedWords.has(w))) unrelated.push(`${seed.id}: ${hook.name}`);
    }
    assert.deepEqual(unrelated, []);
  });
});

describe("randomCampaignSeeds", () => {
  test("offers the requested number of different seeds, without secrets", () => {
    const picks = randomCampaignSeeds(5);
    assert.equal(picks.length, 5);
    assert.equal(new Set(picks.map(p => p.id)).size, 5);
    assert.ok(picks.every(p => !("secrets" in p)));
  });

  test("different rolls give different sets, and asking for more than exist returns them all", () => {
    let n = 0;
    const counter = () => (n++ * 0.37) % 1;
    const first = randomCampaignSeeds(5, () => 0).map(p => p.id);
    assert.notDeepEqual(randomCampaignSeeds(5, counter).map(p => p.id), first);
    assert.equal(randomCampaignSeeds(1000).length, listCampaignSeeds().length);
  });
});

describe("rollBBEGForSeed / rollCampaignSeed", () => {
  test("every roll is the default or fits the seed's tone, and the default can still be rolled", () => {
    for (const { id } of listCampaignSeeds()) {
      const seed = findSeed(id);
      const seen = new Set<string>();
      for (let i = 0; i < 20; i++) seen.add(rollBBEGForSeed(id, () => i / 20));
      for (const name of seen) if (name !== seed.bbeg) assert.equal(findBBEG(name).tone, seed.tone, `${id} rolled ${name}`);
      assert.ok(seen.has(seed.bbeg), `${id}: the default villain is never rolled`);
    }
  });

  test("recent villains are skipped while another fits, and all-recent falls back to the whole pool", () => {
    const pool = seedVillains("crown-of-eternity").map(b => b.name);
    for (let i = 0; i < 10; i++) assert.equal(rollBBEGForSeed("crown-of-eternity", () => i / 10, pool.slice(1)), pool[0]);
    assert.ok(pool.includes(rollBBEGForSeed("crown-of-eternity", Math.random, pool)));
  });

  test("a fixedVillain seed rolls only its default, a pooled seed only its pool, and an open seed any villain of its tone that fits", () => {
    const rolls = (id: string) => new Set(Array.from({ length: 50 }, (_, i) => rollBBEGForSeed(id, () => i / 50)));
    assert.equal(findSeed("blackthorns-secret").fixedVillain, true);
    assert.deepEqual([...rolls("blackthorns-secret")], [findSeed("blackthorns-secret").bbeg]);
    const crown = findSeed("crown-of-eternity");
    assert.deepEqual([...rolls(crown.id)].sort(), [crown.bbeg, ...crown.villainPool!].sort());
    const festival = findSeed("festival-of-fools");
    const fitting = listBBEGs().filter(b => b.name === festival.bbeg || bbegFitsSeed(festival, b)).map(b => b.name);
    assert.deepEqual(seedVillains(festival.id).map(b => b.name).sort(), fitting.sort());
    assert.ok(fitting.length > 1);
  });

  test("a roll brings one or two complications in the seed tone's moods, into the log and the quest notes", () => {
    const moods = mcguffinTables().moodsByTone["gothic-horror"];
    for (let i = 0; i < 20; i++) {
      const { options, complications, picks } = rollCampaignSeed("blackthorns-secret", undefined, () => ((i * 0.37) % 1));
      assert.ok(complications.length >= 1 && complications.length <= 2);
      assert.equal(new Set(complications.map(c => c.name)).size, complications.length);
      for (const c of complications) {
        assert.ok(moods.includes(c.mood), c.name);
        assert.ok(options.log![0].text.includes(c.text) && options.quests![0].notes.includes(c.text));
      }
      assert.ok(picks.some(p => p.table === "villains"));
    }
  });

  test("a roll picks one of the seed's hooks and opening scenes, skips recent ones, and reports both as picks", () => {
    const raw = findSeed("blackthorns-secret");
    const hooks = new Set<string>(), scenes = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const { options, picks } = rollCampaignSeed(raw.id, undefined, () => (i * 0.137) % 1);
      const hook = picks.find(p => p.table === "pcHooks")!.value, scene = picks.find(p => p.table === "openings")!.value;
      assert.ok(raw.pcHooks.includes(hook) && options.quests![0].notes.includes(hook));
      assert.ok(raw.incitingIncidents.includes(scene) && options.log![0].text.includes(scene));
      hooks.add(hook);
      scenes.add(scene);
    }
    assert.equal(hooks.size, raw.pcHooks.length);
    assert.equal(scenes.size, raw.incitingIncidents.length);
    const recent = { pcHooks: raw.pcHooks.slice(1), openings: raw.incitingIncidents.slice(1) };
    for (let i = 0; i < 5; i++) {
      const { picks } = rollCampaignSeed(raw.id, undefined, () => i / 5, recent);
      assert.equal(picks.find(p => p.table === "pcHooks")!.value, raw.pcHooks[0]);
      assert.equal(picks.find(p => p.table === "openings")!.value, raw.incitingIncidents[0]);
    }
  });

  test("bbegOverride names the villain as is, even off-tone; \"random\" rolls", () => {
    assert.equal(rollCampaignSeed("blackthorns-secret", "ashkar vell").bbeg, "Ashkar Vell");
    const rolled = rollCampaignSeed("blackthorns-secret", "random").bbeg;
    assert.ok(seedVillains("blackthorns-secret").some(b => b.name === rolled));
  });
});

describe("seed complications", () => {
  const rows = seedComplications();
  const allMoods = new Set(Object.values(mcguffinTables().moodsByTone).flat());

  test("at least 25 rows, unique names and texts, each with a valid mood", () => {
    assert.ok(rows.length >= 25, `${rows.length} rows`);
    assert.equal(new Set(rows.map(r => r.name)).size, rows.length);
    assert.equal(new Set(rows.map(r => r.text)).size, rows.length);
    assert.deepEqual(rows.filter(r => !allMoods.has(r.mood) || !r.text.trim()).map(r => r.name), []);
  });

  test("every mood a tone uses has at least three complications", () => {
    for (const mood of allMoods) assert.ok(rows.filter(r => r.mood === mood).length >= 3, mood);
  });

  test("no complication decides the PC's looks, past or employer", () => {
    assert.deepEqual(rows.filter(r => /the PC looks|the PC's past|paying the PC|sent for the PC/i.test(r.text)).map(r => r.name), []);
  });

  test("no villain names or published-setting names", () => {
    const text = JSON.stringify(rows);
    for (const b of listBBEGs()) assert.ok(!text.includes(b.name), b.name);
    assert.ok(!/forgotten realms|waterdeep|baldur|neverwinter|greyhawk|eberron|faer[uû]n/i.test(text));
  });
});

test("findSeed tolerates typos and partial ids, as lore_find promises", () => {
  assert.equal(findSeed("generous-lord").id, "the-generous-lord");
  assert.equal(findSeed("blackthorns-secrte").id, "blackthorns-secret");
  assert.throws(() => findSeed("zzzzzzzz"), /not found/);
});

describe("seed wanderers", () => {
  test("every seed lists real SRD monster types to wander, and its campaign carries them plus the villain circle's", () => {
    for (const { id } of listCampaignSeeds()) {
      const seed = findSeedPreview(id);
      assert.ok(seed.wanderTypes?.length, `${id}: wanderTypes`);
      assertWanderers(seed.wanderTypes!);
      const wanderers = loadCampaignSeed(id).wanderers!;
      for (const type of seed.wanderTypes!) assert.ok(wanderers.includes(type), `${id}: ${type}`);
      assertWanderers(wanderers);
    }
  });
});
