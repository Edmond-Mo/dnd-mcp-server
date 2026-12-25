# AGENTS.md

This file provides guidance to AI coding agents (Antigravity, Claude Code, Codex, Cursor, etc.) when working with code in this repository.

## Branch & Fork Overview (`feat/battle-map`)

This fork (`Edmond-Mo/dnd-mcp-server`) keeps `main` tracking upstream (`CuetheGreat/dnd-mcp`) and develops all fork extensions on **`feat/battle-map`**.
- **Always work on `feat/battle-map` (or a short-lived branch off it)** — never switch the live checkout to `main`, or the live MCP server will lose the fork's UI panes, calendar, atlas, battle map, and local book loaders.
- **Keep third-party attributions intact** (Campfire MIT license attribution for the 2D battle map renderer/generator, Ironsworn CC BY 4.0 for `lore/oracle-words.json`).
- **Keep the repo strictly SRD/MIT-clean:** Never commit copyrighted WotC book text, converted sourcebooks, local `homebrew/` / `overrides/` imports, or live campaign saves into this repo.

## Live Engine vs. Local Data Boundary (CRITICAL)

This repo is the **stateless engine**; all live game state, portraits, exploration maps, and local book imports live outside the repo under `DND_MCP_DATA_DIR` (on the user's machine: `C:\dnd\save-data`, paired with `C:\dnd\campaigns\<kebab-slug>\`).

**Do NOT break these persistence and directory contracts:**
1. **`DND_MCP_DATA_DIR` isolation:** Tests MUST NEVER touch the real `data/` or `DND_MCP_DATA_DIR`. Every test file that reaches any store starts with `import "./testDataDir.js"` (or sets a temp `DND_MCP_DATA_DIR` before dynamic imports, as `src/homebrew.test.ts` does).
2. **Local homebrew & override directories under `dataDir`:**
   - `homebrew/monsters/`, `homebrew/equipment/`, `homebrew/magic-items/` (2014 SRD shape)
   - `homebrew/subclasses/`, `homebrew/species/`, `homebrew/backgrounds/`, `homebrew/feats/`, `homebrew/spells/` (2024 SRD shape, validated by `src/homebrew.ts` and read by `src/srd2024.ts` / `src/catalog.ts` / `src/spellcasting.ts`)
   - `overrides/monsters/` (read by `src/srd.ts`'s `readOverrides("monsters")`; takes precedence over 2014 `srd/monsters/` in `findMonster`, `findMonsterExact`, `listMonsters`, and `listMonsterXP` without duplicating list entries — used locally for 2025 Monster Manual stat blocks)
3. **Campaign asset directory resolution (`campaignsAssetsRoot()`):** Resolves `DND_MCP_CAMPAIGNS_DIR` or `path.resolve(dataDir, "../campaigns")`:
   - `<campaignsDir>/<kebab-slug>/portraits/manifest.json` & `v<N>/{upper,fullbody}.jpg` (read by `src/partySheet.ts` for `ui://dnd/party`)
   - `<campaignsDir>/<kebab-slug>/maps/<map-slug>.jpg` (read by `src/atlasService.ts` for `ui://dnd/atlas`)
4. **Persisted JSON fields that must remain backward-compatible:**
   - **Campaign:** `worldClock` (Calendar of Harptos — `src/calendar.ts`), `atlas` (pointcrawl maps, pins, routes — `src/atlas.ts`), `lastSessionRecap` / voice notes / relationships (`close_session`)
   - **Character inventory items:** `slot`, `hand?: "main" | "off" | "ranged"`, `equippedAt`, `baseWeapon`, `baseArmor`
   - **Character/Encounter conditions:** `sourceCaster` (used to auto-expire temporary spell buffs like *Shield of Faith* / *Bless* / *Sleep* on combat end, concentration loss, rests, or time travel via `clearSustainedSpellEffect` / `expireTemporaryEffects`)
   - **Encounter snapshots:** `data/encounters/<campaign>.json` plus post-battle recap `data/encounters/<campaign>.last.json` (`lastEncounterRecapFile`)
5. **MCP Tool Surface Snapshot (`src/__fixtures__/surface.json`):** `src/server.smoke.test.ts` asserts exact tool/prompt/resource names against `surface.json`. Do not rename or remove existing MCP tools without updating callers and running `UPDATE_SURFACE=1 node --import tsx --test src/server.smoke.test.ts`.

## Hot-Reload & Build Loop

The live MCP server is launched via **`scripts/hot-reload-mcp.mjs`**, which runs compiled **`dist/index.js`**, polls `dist/` lock-free for changes, warm-swaps the child process after `tsc` finishes, and emits `notifications/tools/list_changed`.
- **Always run `npm run build`** (`tsc`) after modifying `src/*.ts` — that both type-checks and automatically hot-reloads the live server.
- **UI-only edits (`ui/*.html`)** are read fresh from disk when the side pane is reopened; always syntax-check inline `<script>` blocks (e.g. `new Function(script)`) and **never use native `<select>` elements** in MCP App HTML (broken rendering in Windows dark-mode webviews — use pill buttons instead).

## Fork Modules Added on `feat/battle-map`

- **`src/map/` & `src/battleMapService.ts`** — 2D tactical grid battle map (procedural dungeon/tavern/forest/cave/courtyard/crypt/road/bridge/camp/shoreline generators, fog of war, line of sight, AoE overlays, token drag/move, cover/terrain).
- **`src/calendar.ts`** — Forgotten Realms Calendar of Harptos (`set_time`, `advance_time`, festivals, seasons, time-of-day periods).
- **`src/atlas.ts` & `src/atlasService.ts`** — Pointcrawl World/Region/Local Atlas (`upsert_map`, `upsert_map_pin`, `upsert_map_route`, `travel_to`, `get_world_map`, custom map background JPEG loading).
- **`src/partySheet.ts` & `src/partyInventory.ts`** — Live Party Sheet payload, portrait manifest loader, 6 fixed equipped-only CRPG loadout slots (`Armor`, `Off-Hand`, `Accessory 1`, `Main Hand`, `Ranged`, `Accessory 2`), explicit `Main Hand` / `Off-Hand` / `Ranged` weapon equipping, 5e gear comparison, conflict-free Best-Fit optimizer, and atomic UI equip/transfer/apply handlers (`ui_equip_item`, `ui_transfer_item`, `ui_apply_loadout`).
- **Immersive Combat Masking (`src/encounterService.ts`, `src/conversation.ts`)** — Qualitative enemy HP (`Healthy`/`Wounded`/`Bloodied`/`Critical`/`Down`), deduced AC ranges from live rolls, observable gear tooltips, `encounter_reveal_intel`, post-battle recap mode (`.last.json`), and spoiler-free `playerLine` / `sanitizeMechanicsForPlayer()`.
- **MCP App Side Panes (`ui/`):**
  - `ui/encounter.html` (`ui://dnd/encounter`) — live 2D Battle Map + initiative tracker + post-battle recap
  - `ui/party.html` (`ui://dnd/party`) — live Party Sheet + portraits + Harptos clock + Party Pack / Gear Compare
  - `ui/atlas.html` (`ui://dnd/atlas`) — live interactive Pointcrawl World/Local Atlas
- **`scripts/hot-reload-mcp.mjs`** — zero-downtime stdio proxy with build-triggered reload (`src/hotReloadProxy.test.ts`).

## Commands

```bash
npm install       # install dependencies
npm run dev       # run the server directly from source via tsx (no build step)
npm test          # run the dice mechanics test suite (node:test via tsx)
npm run build     # type-check + compile src/ -> dist/
npm start         # run the compiled server (dist/index.js)
```

Run a single test file directly (faster than the full `npm test` glob):

```bash
node --import tsx --test src/dice.test.ts
```

**Never run `node --test src` (directory form) or `node --test` with no args.** Node's test runner directory discovery in this environment also picks up `index.ts`, which calls `server.connect(transport)` on a `StdioServerTransport` — that opens stdin and hangs forever with no output, since it's waiting for MCP protocol messages, not test input. Always target test files explicitly (a specific file path or the `src/**/*.test.ts` glob used by `npm test`).

`npm test` runs with `--test-concurrency=1`. Several test files (`characterStore.test.ts`, `encounterCharacterSync.test.ts`) exercise real file I/O against the same `data/characters/` directory `characterStore.ts` writes to; Node's test runner otherwise runs test *files* in parallel by default, which caused real, intermittent cross-file races (one file's cleanup deleting another's in-progress data). If you add another test file that touches `data/characters/`, keep character names unique across files rather than relying on concurrency alone.

## Architecture

This is an MCP (Model Context Protocol) server built on `@modelcontextprotocol/sdk`, communicating over stdio. Pure game logic and MCP wiring are split along a hard boundary — logic files never import MCP/transport code, and `index.ts` holds no rolling or rules logic of its own:

- **`src/dice.ts`** — pure dice mechanics (notation parsing, rolling, advantage/disadvantage, DC checks). No MCP/transport imports. This is what `dice.test.ts` exercises directly, without spinning up a server.
- **`src/character.ts`** — a stateful `Character` class (ability scores, HP/AC/proficiency bonus, death saves, XP) whose methods (`rollAbilityCheck`, `attack`, `takeDamage`, `heal`, `rollDeathSave`, ...) wrap `dice.ts`'s functions using the character's own stored modifiers, so callers don't pass a flat modifier by hand every time. No MCP/transport imports; exercised directly by `character.test.ts`.
- **`src/characterStore.ts`** — file-backed persistence for `Character`s. Saves/loads a `Character` as JSON under `data/characters/` (gitignored, like `dist/` — runtime state, not source), keyed by a slugified name. `slugify` rejects a name that would collapse to an empty or colliding slug rather than risk two characters overwriting the same file. `loadOrThrow` is the shared "load or throw a clear error" helper `index.ts`'s character tools use.
- **`src/encounter.ts`** — a stateful `Encounter` class (turn order, per-combatant hp, XP) for tracking a single active combat. Deliberately storage-agnostic — no `characterStore` import, no knowledge of whether a combatant is a persisted `Character` or an ad-hoc monster. That resolution (loading a persisted character's real hp/ac/dex modifier, or using caller-supplied values for an ad-hoc combatant) lives in `index.ts`'s `start_encounter` handler. State is in-memory only (not file-backed) — a deliberate scope choice, unlike `Character`.
- **`src/srd.ts`** — read-only lookups (`findMonster`/`findEquipment`/`findMagicItem`) against the D&D 5e SRD data cached under `srd/` (committed to git, unlike `data/` — static reference data, not runtime state). No MCP/transport imports, no network access at runtime.
- **`src/lore.ts`** — read-only lookups against a hand-authored narrative content library under `lore/` (also committed, like `srd/`): NPCs, locations, and quest hooks the AI can draw from when the story needs one, distinct from the *live* record of what's actually happened in a given campaign. A `LoreNPC` can carry an optional `statBlock` referencing an `srd.ts` monster index (e.g. `"commoner"`) for when it needs mechanical stats, rather than duplicating hp/ac data into `lore/`.
- **`src/campaign.ts`** — a stateful `Campaign` class: the live, evolving record of one specific playthrough (an overwritten `currentSummary`, tracked `quests`/`npcs`/`locations`, and an append-only, self-timestamping `log`). Unlike `lore.ts`'s reusable pool, this is what actually happened -- an NPC pulled in from `lore.ts` gets its own live record here via `addNPC`, evolving independently of its (untouched) library template. `updateNPC`/`updateLocation` only apply keys with *defined* values from their `updates` object, so an untouched optional field from a tool call (`undefined`, not absent) can't blank out an existing value.
- **`src/campaignStore.ts`** — file-backed persistence for campaigns, keyed by slugified name under `data/campaigns/` (mirrors `characterStore.ts`'s one-file-per-name pattern, unlike the old single fixed-path file). Exactly one campaign is "active" at a time, tracked by a small pointer file (`data/active-campaign.json`) so every existing zero-arg `exists()`/`load()` call site keeps working unchanged. A legacy single `data/campaign.json` (this store's shape before multi-campaign support) is migrated in automatically, exactly once, the first time any read entry point (`exists()`/`load()`/`existsNamed()`/`getActiveName()`/`list()`) resolves state -- not gated behind just one of them, so no caller can observe a false "nothing exists" result while an unmigrated legacy file is still on disk.
- **`src/campaignSeed.ts`** — reads the hand-authored `campaign-seed.json` (committed, like `lore/`/`srd/`): the campaign's premise (BBEG, setting, central conflict) as a `CampaignOptions`-shaped starting point. `start_campaign` seeds a fresh `Campaign` from it by default (`useSeed: false` to start blank). Distinct from `lore.ts` again: this is one specific authored premise for *this* campaign, not a pool of interchangeable pieces.
- **`src/index.ts`** — the MCP wiring layer only. Registers each tool via `registerTool` (name, Zod `inputSchema`, handler returning `{ content: [{ type: "text", ... }] }`), then connects a `StdioServerTransport`. Holds no rolling/rules logic itself.

`scripts/fetchSrd.ts` is a separate category from `src/`: a one-time developer tool (`npm run fetch-srd`) that fetches SRD data from the live `dnd5eapi.co` API and writes it to `srd/`. It's outside `tsconfig.json`'s `include`, so it's never part of the `tsc` build or `dist/`, and it never runs at server runtime — only when a developer explicitly wants to resync the cache.

When adding a new mechanic (e.g. saving throws with conditions, damage rolls with resistance), implement and test it in `dice.ts` (or `character.ts`, for anything that depends on a character's persistent state) first, then expose it as a thin tool registration in `index.ts`. Keep that separation — it's what makes the logic testable without an MCP client.

### Module resolution

The project uses `"module": "NodeNext"` with `"type": "module"` in package.json. Relative imports between source files must use `.js` extensions (e.g. `import { rollDie } from "./dice.js"`) even though the source files are `.ts` — this is standard NodeNext/ESM convention and is what lets both `tsc` (compiling to `dist/`) and `tsx` (running `src/` directly) resolve the same import specifiers correctly.

### Dice notation

`parseNotation`/`rollNotation` in `dice.ts` support standard `NdM[+/-K]` notation (count 1-100, sides 2-1000) via a single regex (`NOTATION_RE`). `rollD20` is a separate path specifically for d20 mechanics (advantage/disadvantage, critical hit/miss detection) rather than being generalized into the NdM parser, since 5e's advantage/disadvantage rule (roll twice, keep one) doesn't generalize to arbitrary dice pools.
