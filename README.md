# dnd-mcp

A local MCP (Model Context Protocol) server that lets Claude run a D&D 5e campaign as your Dungeon Master. The server owns the mechanics — dice, character sheets, initiative, HP, conditions, XP, SRD rules lookups — and remembers the campaign between sessions. Claude narrates. Rolls come from the engine, never from the model's imagination.

## Setup

Requires [Node.js](https://nodejs.org) 20+ and Claude Code or Claude Desktop.

```bash
git clone https://github.com/CuetheGreat/dnd-mcp.git
cd dnd-mcp
npm install
```

### Claude Code

The repo ships a `.mcp.json`, so running `claude` in this folder offers to enable the `dnd_mcp` server. It runs straight from source (`npx tsx src/index.ts`), so there's no build step. It doesn't reload on edits: after changing `src/`, reconnect the server (`/mcp`) or start a new session, or new and changed tools won't show up.

The Dungeon Master persona ("Ael") comes with it as a project skill: type `/dm` to start a session.

To use it from any folder instead, install it as a plugin (server plus `/dm` skill) from your clone:

```
/plugin marketplace add /absolute/path/to/dnd-mcp
/plugin install dnd-mcp@dnd-mcp
```

Run `npm install` in the clone first: the plugin runs from the clone, using its `node_modules`. It keeps games in Claude Code's own data folder for the plugin, not the repo's `data/`.

### Companion dispatch

Party companions can be voiced by a separate, tool-free agent instead of the DM. In Claude Code, start play with `npm run build && npm run play` (extra args pass through to `claude`). This launches `claude` with a named `companion` subagent that has no tools, plus DM instructions to dispatch to it, so the probe can pass. A plain `claude` session has no such agent and falls back to direct DM roleplay.

The tools behind it:

- `conversation_begin` — choose up to two relevant speakers, respecting direct address, player actions, rules questions and initiative. Given `scene` and `task`, it also returns the first speaker's packet.
- `conversation_record_line` — record named dialogue only in the player's confirmed direct-DM fallback mode.
- `conversation_render` — compose short DM narration, accepted named dialogue and roll results, then pause for the player.
- `companion_dispatch_probe` — begin a fresh host capability check with a synthetic companion; no saves are changed.
- `companion_dispatch_prepare` — prepare a current party companion's persona and known scene after the probe passes; rejects human characters.
- `companion_dispatch_complete` — validate an agent's intent, or report a failure requiring an explicit fallback. With `render: true` and `blocks`, the last speaker's reply also renders the scene.

The host must actually launch an isolated agent with tools disabled; MCP cannot check that one ran. `npm run test:companion-host` is the opt-in smoke test that proves it for Claude Code. Load [the DM persona](dm-persona.md) in your host.

### Claude Desktop (bundle)

```bash
npm run pack   # builds dnd_mcp.mcpb
```

Double-click `dnd_mcp.mcpb` (or drag it into Settings → Extensions). Claude Desktop asks you to pick a folder for your games. Start a session from the `dm` prompt.

### Claude Desktop (from source)

Or add this to `claude_desktop_config.json` (Settings → Developer → Edit Config), with your real path:

```json
{
  "mcpServers": {
    "dnd_mcp": {
      "command": "npx",
      "args": ["tsx", "/absolute/path/to/dnd-mcp/src/index.ts"],
      "cwd": "/absolute/path/to/dnd-mcp"
    }
  }
}
```

Restart Claude Desktop afterwards.

### After changing the code

A running server keeps the code it started with. After pulling changes (`git pull && npm install`) or editing `src/`, reconnect the server (`/mcp` in Claude Code, or restart Claude Desktop) before playing.

## Your first session

1. Start the DM: `/dm` in Claude Code. In Claude Desktop, pick the server's `dm` prompt from the prompt menu (or just ask Claude to start a D&D campaign). `recap` and `new_character` prompts are there too.
2. The DM loads the campaign. If none exists yet, it helps you start one, optionally from the premise gallery in `campaign-seeds.json`. A premise is a setting: each new campaign rolls its villain (from those that fit the setting's tone and levels) and one or two complications, so the same premise plays differently twice. The DM keeps both to itself.
3. Session zero: the DM asks how dark and lethal you want the game, plus your lines (never appears) and veils (happens off-screen). It's stored on the campaign and respected from then on.
4. Make a character. Point-buy or rolled scores, any 2024 SRD species/class/background (`create_character_from_srd`).
5. Play. The DM narrates, then stops and waits for you at every decision. Every roll is shown as a line like `d20 14 + 5 = 19 vs AC 15 → hit`. Combat runs one turn at a time with real initiative.
6. Stop whenever you like: the DM closes the session with a recap, and next time opens with a "previously on".

### Reply template

When another agent plays the character, or you want tight turns, reply in this shape. Each message covers only the next uncertain moment (2-3 steps at most; one turn per message in combat). Wait for the DM's reply before sending another, and mark any change to something already resolved with `RETCON:`. Fields that don't apply this turn can be left out.

```
ACTION: <one line: what your character does this turn>
<in-character speech and action>
IF: <condition> → <response>   (only branches that matter; say "only if" or "regardless")
STANDING: <new or changed standing orders>
RULING?: <any rules question>
OOC: <anything else>
```

Example:

```
ACTION: Lager kills the next homunculus and keeps a boot on the box.

Lager watches the bend where the grey coat vanished, then turns on the two that are left.
"Everybody owes him." Lager spits. "Not me. Not yet."

IF: Homunculus 2 dies → Lager attacks Homunculus 3 next turn, regardless of where it is.
IF: either one flies at the hooded captive → Lager uses Eldritch Blast on it, only if it's within 120 ft.
STANDING: Boot stays on the box. Shield only for a hit that would drop Lager under 15 HP. When the fight ends, hood and tie the captive and load the box on the bay.
RULING?: Does the poison allow a new Con save each round, or is it a flat minute?
OOC: Noting the man in grey's lines; they support Lager's working theory.
```

## Where your data lives

Characters, campaigns and homebrew are JSON files under `data/` (gitignored) when run from the repo, in the folder you picked for the Desktop bundle, or the plugin's data folder under Claude Code. Set `DND_MCP_DATA_DIR` in the server's environment to keep them somewhere else. Back up that folder to back up your games.

## What's in the box

The server has 104 tools (two of them used only by the encounter tracker). The main ones:

- **Dice:** any `NdM+K` notation, d20 rolls with advantage/disadvantage, checks against a DC, damage with crits/resistance/vulnerability.
- **Characters:** creation from the 2024 SRD, checks and saves, attacks, damage/healing with temp HP and death saves, conditions with durations, rests and hit dice, inventory and equipment bonuses, class resources, spellcasting (slots, spell attacks and saves, concentration), level-up, gold and shopping.
- **Encounters:** initiative and turn order the server enforces (one action, bonus action and reaction per turn; Extra Attack and Multiattack), searching defeated creatures for the gear and coins they really carried, `generate_hoard` for a lair, chest or quest reward (coins, gems and art, magic items), `generate_mcguffin` for a campaign-defining quest object (rival seekers, legends, a hidden truth and a price), one-call attacks (monsters attack from their real stat blocks), `apply_damage`, `heal`, `add_condition` and `remove_condition` for any combatant or saved character, in a fight or not, `loot_creature target: "all"` to search every body at once, `end_encounter`'s `chaosDelta` and `logText` for the fight's aftermath, and a story path (not a game over) when the whole party falls, HP/conditions synced with character sheets, melee/near/far zones, XP awards, encounter difficulty. In clients that render MCP Apps (Claude Desktop and claude.ai, for example), fights also show a live tracker of initiative, HP, conditions and zones, with HP and condition controls.
- **Campaign memory:** summary, session recaps, stakes and lines/veils, timestamped log, quests, NPCs with motives, locations, secrets the party hasn't found, party roster. `upsert_quest`, `upsert_npc` and `upsert_location` create or update a record in one call (`remove: true` deletes it), and `get_campaign quest: <name>` shows one quest in full while the session brief stays short. Several campaigns can exist, with one active. An in-progress fight survives a restart.
- **Oracle:** yes/no questions about the world answered by the dice (six answers, from "yes, and" to "no, and"), so the DM doesn't just tell you what you want to hear. Now and then a random event pulls in a real NPC, quest, place or secret from your campaign; `set_campaign chaos` (1-9) controls how often, and affects only the oracle.
- **Reference:** SRD monsters, conditions, equipment, magic items (2014), plus 2024 classes, subclasses, species, backgrounds, feats, weapons, gear, spells.
- **Homebrew:** show the DM a homebrew monster, weapon or item (a screenshot or pasted page) and, once you approve its transcription, `homebrew_add` saves it under your data folder, never in the repo. From then on it fights, makes up most magic loot, turns up in random encounters and lookups like SRD content, under both rulesets. `homebrew_add kind subclass`, `homebrew_add kind species` and `homebrew_add kind background` do the same for a subclass, species or background (2024 rules): `level_up_character` takes the subclass and lists its features at their levels, and `create_character_from_srd` takes the species and background. `remove_homebrew` deletes one.
- **Wandering encounters:** `encounter_check` at each travel watch or rest rolls against a per-campaign clock (tempo `steady`, `gentle` or `swingy` via `set_campaign tempo`) whose odds rise with each quiet check and drop after a fight. A fight comes with a reaction roll and a distance, and hard ones show signs first; `start_encounter fromCheck: true` starts the rolled fight. A quiet check can still turn up a hazard or a discovery that fits the campaign's tone (not repeated soon, even across campaigns), a stranger or a story thread.
- **Threats that outlive the villain:** story threads move a campaign's active threats along their escalation stages, taking turns, with each stage waiting until the party's level is ready for it (until then a thread only shows signs). Each threat comes to a head once. When the last one falls, a successor steps in: a surviving lieutenant, a new villain or calamity of the campaign's tone, or a consequence of the victory. If the villain won instead, the next threat is what their victory brings.
- **Random tables:** `roll_npc` for a stranger (name, occupation, want and how hard they chase it, manner, quirk, virtue, flaw, temperament, look, mood, and reactions when attacked, bribed, threatened, betrayed or flattered) and `roll_encounter` for a fight at a rolled difficulty, so the DM doesn't invent them. `generate_companion` rolls a whole companion at the party's level (species, class, background, scores, subclass, skills, gear, spells, weapon masteries and a persona), saves it and adds it to the party, so companions don't all come out alike. `generate_companion fromNpc` turns a campaign NPC (a premise's companion, say) into a party member instead.
- **Lore library:** hand-authored NPCs, locations, quest hooks and villains (`lore/`) for the DM to draw on.

## Development

```bash
npm run dev        # run the server from source (blocks on stdin, waiting for an MCP client)
npm test           # run the test suite
npm run build      # type-check and compile to dist/
npm start          # run the compiled server
npm run fetch-srd  # resync the SRD cache from the public APIs
```

See `CLAUDE.md` for the architecture.

## Credits

This work includes material from the System Reference Document 5.1 ("SRD 5.1") by Wizards of the Coast LLC, available at https://dnd.wizards.com/resources/systems-reference-document. The SRD 5.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.

This work includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.

The SRD data in `srd/` and `srd2024/` was retrieved through the [D&D 5e SRD API](https://www.dnd5eapi.co) and [Open5e](https://open5e.com). This project is unofficial and is not affiliated with or endorsed by Wizards of the Coast. Dungeons & Dragons is a trademark of Wizards of the Coast LLC.

The oracle's spark words (`lore/oracle-words.json`) and its "no, and" price table (adapted, in `src/oracle.ts`) are based on Ironsworn, created by Shawn Tomkin, and licensed for our use under the Creative Commons Attribution 4.0 International License (https://creativecommons.org/licenses/by/4.0/).

## License

The code is released under the [MIT License](LICENSE). The SRD and Ironsworn content keep their own CC BY 4.0 licenses, as credited above.
