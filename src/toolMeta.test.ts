import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { ALWAYS_LOAD, toolAnnotations } from "./toolMeta.js";

describe("toolAnnotations", () => {
  test("lookups, lists and rolls are read-only and idempotent", () => {
    for (const name of ["get_campaign", "list_characters", "srd_lookup", "lore_find", "roll", "character_ability_check"]) {
      const a = toolAnnotations(name);
      assert.equal(a.readOnlyHint, true, name);
      assert.equal(a.destructiveHint, false, name);
      assert.equal(a.idempotentHint, true, name);
    }
  });

  test("deletes and removals are destructive", () => {
    for (const name of ["delete_character", "delete_campaign", "party_member", "remove_homebrew", "trim_log", "discard_encounter", "character_item", "character_trait", "character_spell", "character_proficiency", "sell_item", "homebrew_add"]) {
      assert.equal(toolAnnotations(name).destructiveHint, true, name);
    }
    assert.equal(toolAnnotations("remove_condition").destructiveHint, false);
  });

  test("ordinary writers are neither read-only nor destructive; setters are idempotent", () => {
    for (const name of ["apply_damage", "heal", "add_condition", "remove_condition"]) {
      assert.deepEqual(toolAnnotations(name), { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }, name);
    }
    for (const name of ["upsert_quest", "upsert_npc", "upsert_location"]) {
      assert.deepEqual(toolAnnotations(name), { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }, name);
    }
    assert.equal(toolAnnotations("encounter_set_zone").idempotentHint, true);
    assert.equal(toolAnnotations("encounter_move_token").idempotentHint, true);
    assert.deepEqual(toolAnnotations("ui_get_battle_map"), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("set_campaign"), { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("set_time"), { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("advance_time"), { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
    assert.deepEqual(toolAnnotations("get_party_sheet"), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("ui_get_party_sheet"), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("ui_get_character_portrait"), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("get_world_map"), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("ui_get_world_map"), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("ui_get_map_image"), { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("upsert_map"), { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("upsert_map_pin"), { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("upsert_map_route"), { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    assert.deepEqual(toolAnnotations("travel_to"), { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  });

  test("the always-load set names per-turn tools", () => {
    for (const name of ["get_campaign", "next_turn", "encounter_check", "oracle", "character_ability_check", "start_encounter", "apply_damage", "cast_spell", "upsert_npc", "add_log_entry"]) assert.ok(ALWAYS_LOAD.has(name), name);
  });
});
