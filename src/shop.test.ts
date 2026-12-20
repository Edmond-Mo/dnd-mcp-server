import "./testDataDir.js"
import { test } from "node:test"
import assert from "node:assert/strict"
import { Campaign } from "./campaign.js"
import { Character } from "./character.js"
import { save as saveCampaign } from "./campaignStore.js"
import { loadOrThrow, save } from "./characterStore.js"
import { buyItem, sellItem } from "./shop.js"

const abilityScores = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 }

test("buyItem charges the listed price, adds the item and saves", () => {
  const campaign = new Campaign({ name: "Shop Test" })
  campaign.addNPC({ name: "Greta", description: "smith", disposition: "friendly", shop: [{ itemName: "Longsword", price: 20 }] })
  saveCampaign(campaign)
  save(new Character({ name: "Buyer", abilityScores, maxHP: 10, ac: 10, gold: 25 }))
  const result = buyItem("Buyer", "Greta", "Longsword")
  assert.equal(result.goldRemaining, 5)
  const saved = loadOrThrow("Buyer")
  assert.equal(saved.gold, 5)
  assert.ok(saved.inventory.some(i => i.name === "Longsword"))
  assert.throws(() => buyItem("Buyer", "Greta", "Longsword"), /can't afford/)
  assert.throws(() => buyItem("Buyer", "Greta", "Shield"), /doesn't sell/)
})

test("sellItem removes the item, pays its sale price and saves", () => {
  const c = new Character({ name: "Seller", abilityScores, maxHP: 10, ac: 10 })
  c.addItem({ name: "Longsword" })
  save(c)
  assert.throws(() => sellItem("Seller", "Longsword", 8), /at most 7.5/)
  assert.equal(sellItem("Seller", "Longsword").price, 7.5)
  const saved = loadOrThrow("Seller")
  assert.equal(saved.gold, 7.5)
  assert.ok(!saved.inventory.some(i => i.name === "Longsword"))
})
