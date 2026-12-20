/**
 * buy_item and sell_item's money flows: a vendor's listed price, or an item's sale price, moved between
 * a character's gold and inventory. No MCP code; `save` defaults to the character store, and index.ts
 * passes its saveAndSync so the active fight sees the change.
 */
import type { Character } from "./character.js"
import { addItemFromCatalog, withArmorRefresh } from "./characterBuilder.js"
import { load as loadCampaign } from "./campaignStore.js"
import { loadOrThrow, save as saveCharacter } from "./characterStore.js"
import { salePrice, validateShopStock } from "./srd.js"

/** Charges a character a vendor NPC's listed price and adds the item (unequipped, no bonuses). */
export function buyItem(characterName: string, npcName: string, itemName: string, save: (c: Character) => void = saveCharacter) {
  const campaign = loadCampaign()
  const npc = campaign.npcs.find(n => n.name === npcName)
  if (!npc) {
    throw new Error(`NPC "${npcName}" not found in the campaign.`)
  }
  const listing = npc.shop?.find(s => s.itemName === itemName)
  if (!listing) {
    throw new Error(`"${npcName}" doesn't sell "${itemName}".`)
  }
  // Shop stock saved before prices were checked may list an item for free.
  validateShopStock([listing])
  const character = loadOrThrow(characterName)
  if (!character.spendGold(listing.price)) {
    throw new Error(
      `${characterName} can't afford "${itemName}" (${listing.price}gp, has ${character.gold}gp).`,
    )
  }
  withArmorRefresh(character, itemName, () => addItemFromCatalog(character, { name: itemName }))
  save(character)
  return { characterName, itemName, price: listing.price, goldRemaining: character.gold, inventory: character.inventory }
}

/** Removes an item from a character's inventory and pays its sale price (`price` may be lower, never higher). */
export function sellItem(name: string, itemName: string, price?: number, save: (c: Character) => void = saveCharacter) {
  const character = loadOrThrow(name)
  const resolvedPrice = salePrice(itemName, price)
  withArmorRefresh(character, itemName, () => character.removeItem(itemName, 1))
  character.addGold(resolvedPrice)
  save(character)
  return { name, itemName, price: resolvedPrice, gold: character.gold, inventory: character.inventory }
}
