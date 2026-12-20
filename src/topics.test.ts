import "./testDataDir.js";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { uniformPick } from "./dice.js";
import { Campaign, campaignConstraints } from "./campaign.js";
import { startCampaign } from "./campaignStore.js";
import { contentTopics, splitTopics, topicNamed, withinLimits } from "./topics.js";

describe("content topics", () => {
  test("the list is the requirements' fixed list, with unique ids", () => {
    const ids = contentTopics().map(t => t.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ["gore", "torture", "sexual-content", "harm-to-children", "animal-harm", "self-harm", "abuse", "slavery", "bigotry", "drug-use", "body-horror", "spiders", "insects", "drowning"]) {
      assert.ok(ids.includes(id), id);
    }
  });

  test("entries naming a topic by id or label become topics; the rest stay free text", () => {
    assert.equal(topicNamed("Harm to children"), "harm-to-children");
    assert.equal(topicNamed(" SPIDERS "), "spiders");
    assert.deepEqual(splitTopics(["harm_to_children", "no clowns", "Spiders"]), { topics: ["harm-to-children", "spiders"], free: ["no clowns"] });
  });

  test("1,000 rolls with a line never return a row tagged with it; as a veil, those rows come back offscreen", () => {
    const rows = [
      { text: "a lost child", topics: ["harm-to-children"] },
      { text: "a flooded cellar", topics: ["drowning"] },
      { text: "a quiet road", topics: [] },
      { text: "an untagged row" },
    ];
    let seed = 7;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const lined = withinLimits(rows, { lineTopics: ["harm-to-children"] });
    for (let i = 0; i < 1000; i++) assert.notEqual(uniformPick(lined, rng).text, "a lost child");
    const veiled = withinLimits(rows, { veilTopics: ["harm-to-children"] });
    for (let i = 0; i < 1000; i++) {
      const row = uniformPick(veiled, rng);
      assert.equal(row.offscreen, row.text === "a lost child" ? true : undefined);
    }
    assert.equal(withinLimits(rows, undefined), rows);
  });

  test("a campaign keeps topics apart from free text, and its constraints reach replies", () => {
    const campaign = new Campaign({ name: "Limits" });
    assert.equal(campaignConstraints(campaign), undefined);
    campaign.setStakes({ lines: ["Harm to children", "no real-world politics"], veils: ["torture"] });
    assert.deepEqual(campaign.linesAndVeils, { lines: ["no real-world politics"], veils: [], lineTopics: ["harm-to-children"], veilTopics: ["torture"] });
    assert.deepEqual(campaignConstraints(campaign), campaign.linesAndVeils);
    // Only the veils change: the lines keep their topics.
    campaign.setStakes({ veils: [] });
    assert.deepEqual(campaign.linesAndVeils!.lineTopics, ["harm-to-children"]);
  });

  test("start_campaign applies session zero before the seed rolls", () => {
    const { campaign } = startCampaign("Safe Start", "blackthorns-secret", undefined, Math.random, {}, { stakes: "grim", lines: ["harm to children"], veils: ["gore"] });
    assert.equal(campaign.stakes, "grim");
    assert.deepEqual(campaign.linesAndVeils!.lineTopics, ["harm-to-children"]);
    assert.deepEqual(campaign.linesAndVeils!.veilTopics, ["gore"]);
  });
});
