import "./testDataDir.js"
import { describe, test, beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  formatTravelHours,
  removeAtlasMap,
  removeAtlasPin,
  removeAtlasRoute,
  upsertAtlasMap,
  upsertAtlasPin,
  upsertAtlasRoute,
} from "./atlas.js"
import { buildAtlasPayload, loadMapBackgroundImage, travelPartyTo } from "./atlasService.js"
import { Campaign, campaignBrief } from "./campaign.js"
import { deleteNamed as deleteCampaignNamed, existsNamed as campaignExistsNamed, save as saveCampaign } from "./campaignStore.js"

const TEST_CAMPAIGN = "Atlas Test Campaign"
let tmpCampaignsDir = ""
const prevCampaignsEnv = process.env.DND_MCP_CAMPAIGNS_DIR

beforeEach(() => {
  tmpCampaignsDir = fs.mkdtempSync(path.join(os.tmpdir(), "dnd-mcp-atlas-"))
  process.env.DND_MCP_CAMPAIGNS_DIR = tmpCampaignsDir
})

afterEach(() => {
  if (campaignExistsNamed(TEST_CAMPAIGN)) deleteCampaignNamed(TEST_CAMPAIGN)
  if (prevCampaignsEnv === undefined) delete process.env.DND_MCP_CAMPAIGNS_DIR
  else process.env.DND_MCP_CAMPAIGNS_DIR = prevCampaignsEnv
  if (tmpCampaignsDir) fs.rmSync(tmpCampaignsDir, { recursive: true, force: true })
})

describe("pointcrawl exploration atlas", () => {
  test("creates nested maps, pins, routes, filters hidden secrets, and advances Harptos clock on travel_to", () => {
    const camp = new Campaign({
      name: TEST_CAMPAIGN,
      setting: "Forgotten Realms — Sword Coast",
      locations: [
        { name: "The Drowned Reed", description: "Smoky fen-edge taproom", notes: "Fallback rendezvous." },
        { name: "Third Gallows", description: "Mossy hummock in deep fog" },
      ],
      npcs: [
        { name: "Soren Barrow", description: "Tattooed guard", disposition: "friendly", lastSeen: "The Drowned Reed taproom" },
        { name: "Dead Bandit", description: "Fallen foe", disposition: "slain", lastSeen: "The Drowned Reed" },
      ],
    })
    camp.setWorldClock({ year: 1492, month: "Marpenoth", day: 14, hour: 20, minute: 0, weather: "Fen fog" })

    // Create region map + pins + routes (including a hidden pin and undiscovered secret route)
    let m = upsertAtlasMap(camp.atlas, { name: "Gallowmere Fen", scope: "local", theme: "fen", scaleLabel: "1 in ≈ 1 mile" })
    camp.atlas = m.atlas
    assert.equal(m.created, true)

    camp.atlas = upsertAtlasPin(camp.atlas, { name: "The Drowned Reed", x: 20, y: 70, kind: "tavern", setPartyHere: true }).atlas
    camp.atlas = upsertAtlasPin(camp.atlas, { name: "Third Gallows", x: 75, y: 30, kind: "landmark", status: "rumored", summary: "Where Old Aggie's prints vanish" }).atlas
    camp.atlas = upsertAtlasPin(camp.atlas, { name: "Grizelda's Hut", x: 88, y: 18, kind: "hazard", status: "hidden", summary: "DM secret lair" }).atlas

    upsertAtlasRoute(camp.atlas, {
      from: "The Drowned Reed",
      to: "Third Gallows",
      kind: "trail",
      travelHours: 2.5,
      label: "Willow Causeway",
      notes: "Follow three knotted willow withes",
    })
    upsertAtlasRoute(camp.atlas, {
      from: "Third Gallows",
      to: "Grizelda's Hut",
      kind: "secret",
      travelHours: 0.5,
      discovered: false,
    })

    // Round-trip through JSON & campaignBrief
    const reloaded = Campaign.fromJSON(JSON.parse(JSON.stringify(camp)))
    const brief = campaignBrief(reloaded, [])
    assert.deepEqual(brief.partyLocation, {
      map: "Gallowmere Fen",
      mapId: "gallowmere-fen",
      pin: "The Drowned Reed",
      pinId: "the-drowned-reed",
    })
    saveCampaign(reloaded)

    // Secret-free player payload hides hidden pin & undiscovered route, enriches NPCs & location notes
    const payload = buildAtlasPayload()
    assert.equal(payload.hasAtlas, true)
    assert.equal(payload.activeMap?.pins.length, 2)
    assert.equal(payload.activeMap?.routes.length, 1)
    assert.equal(JSON.stringify(payload).includes("Grizelda's Hut"), false)
    assert.equal(JSON.stringify(payload).includes("Dead Bandit"), false)

    const reed = payload.activeMap!.pins.find(p => p.id === "the-drowned-reed")!
    assert.equal(reed.isPartyHere, true)
    assert.equal(reed.locationDescription, "Smoky fen-edge taproom")
    assert.deepEqual(reed.npcsHere.map(n => n.name), ["Soren Barrow"])

    // Fast unchanged hash check
    const same = buildAtlasPayload({ sinceHash: payload.hash })
    assert.equal(same.unchanged, true)

    // Travel to Third Gallows -> upgrades to visited, advances Harptos clock +2h30m (20:00 -> 22:30), logs journey
    const travel = travelPartyTo(reloaded, { destination: "Third Gallows", weather: "Thick marsh mist" })
    assert.equal(travel.from?.name, "The Drowned Reed")
    assert.equal(travel.to.name, "Third Gallows")
    assert.equal(travel.travelHours, 2.5)
    assert.equal(travel.travelLabel, "2h 30m")
    assert.equal(travel.recommendedEncounterChecks, 1)
    assert.equal(travel.time?.hour, 22)
    assert.equal(travel.time?.minute, 30)
    assert.equal(travel.time?.weather, "Thick marsh mist")
    assert.equal(reloaded.atlas!.maps[0].pins.find(p => p.id === "third-gallows")?.status, "visited")
    assert.ok(travel.logged?.text.includes("Traveled from The Drowned Reed to Third Gallows via Willow Causeway (2h 30m)"))

    // Clean removals
    removeAtlasRoute(reloaded.atlas, "The Drowned Reed", "Third Gallows")
    assert.equal(reloaded.atlas!.maps[0].routes.length, 1)
    removeAtlasPin(reloaded.atlas, "Grizelda's Hut")
    assert.equal(reloaded.atlas!.maps[0].routes.length, 0)
    const afterRemoveMap = removeAtlasMap(reloaded.atlas, "gallowmere-fen")
    assert.equal(afterRemoveMap.atlas, undefined)
  })

  test("loads custom map art from campaigns/<slug>/maps/ and blocks path traversal", () => {
    const camp = new Campaign({ name: TEST_CAMPAIGN })
    const mapsDir = path.join(tmpCampaignsDir, "atlas-test-campaign", "maps")
    fs.mkdirSync(mapsDir, { recursive: true })
    fs.writeFileSync(path.join(mapsDir, "sword_coast.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    camp.atlas = upsertAtlasMap(camp.atlas, {
      name: "Sword Coast",
      scope: "region",
      backgroundImage: "sword_coast.png",
    }).atlas
    camp.atlas = upsertAtlasMap(camp.atlas, {
      name: "Bad Path Map",
      scope: "local",
      backgroundImage: "../../secret.png",
    }).atlas
    saveCampaign(camp)

    const goodPayload = buildAtlasPayload({ mapId: "sword-coast" })
    assert.equal(goodPayload.activeMap?.hasBackgroundImage, true)
    assert.deepEqual(goodPayload.availableMapImages, ["sword_coast.png"])

    const img = loadMapBackgroundImage("sword-coast")
    assert.equal(img.mimeType, "image/png")
    assert.ok(img.dataUri.startsWith("data:image/png;base64,"))

    const badPayload = buildAtlasPayload({ mapId: "bad-path-map" })
    assert.equal(badPayload.activeMap?.hasBackgroundImage, false)
    assert.throws(() => loadMapBackgroundImage("bad-path-map"), /No custom map image found/)
  })

  test("formats travel hours cleanly across minutes, hours, and full days", () => {
    assert.equal(formatTravelHours(0.5), "30 min")
    assert.equal(formatTravelHours(2), "2h")
    assert.equal(formatTravelHours(2.5), "2h 30m")
    assert.equal(formatTravelHours(24), "1 day")
    assert.equal(formatTravelHours(72), "3 days")
  })

  test("masks unintroduced NPC names on player-facing atlas pins until nameKnown is true", () => {
    const camp = new Campaign({
      name: TEST_CAMPAIGN,
      npcs: [
        {
          name: "Bess Bramstead",
          description: "Young woman on the stoop",
          disposition: "suspicious",
          lastSeen: "Bramstead Cottage stoop",
          nameKnown: false,
          alias: "Young woman with a birch broom",
        },
        {
          name: "Mystery Watcher",
          description: "Hooded figure",
          disposition: "aloof",
          lastSeen: "Bramstead Cottage hedge",
          nameKnown: false,
        },
      ],
    })
    camp.atlas = upsertAtlasMap(camp.atlas, { name: "Hamlet", scope: "local" }).atlas
    camp.atlas = upsertAtlasPin(camp.atlas, {
      mapId: "hamlet",
      name: "Bramstead Cottage",
      x: 40,
      y: 60,
      status: "visited",
    }).atlas
    saveCampaign(camp)

    const masked = buildAtlasPayload()
    const names = masked.activeMap!.pins[0].npcsHere.map(n => n.name)
    assert.deepEqual(names, ["Young woman with a birch broom", "Unnamed stranger"])
    assert.ok(!names.includes("Bess Bramstead"))
    assert.ok(!names.includes("Mystery Watcher"))

    camp.upsertNPC("Bess Bramstead", { nameKnown: true })
    saveCampaign(camp)
    const revealed = buildAtlasPayload()
    assert.equal(revealed.activeMap!.pins[0].npcsHere[0].name, "Bess Bramstead")
  })

  test("hides secret-only sub-maps, omits DM locationNotes, ignores departed NPCs, and preserves sinceHash across map tabs", () => {
    const camp = new Campaign({
      name: TEST_CAMPAIGN,
      locations: [
        { name: "Harlow Farm", description: "Stone-walled pasture farm.", notes: "DM-only: Bess hid the key here." },
        { name: "Waterdeep", description: "City of Splendors.", notes: "DM-only secret plot." },
      ],
      npcs: [
        { name: "Traveler", description: "Courier", disposition: "neutral", lastSeen: "Left Harlow Farm heading to Waterdeep" },
        { name: "Kesh", description: "Guard", disposition: "guarded", lastSeen: "Harlow Farm gate" },
      ],
    })
    camp.atlas = upsertAtlasMap(camp.atlas, { name: "Region", scope: "region" }).atlas
    camp.atlas = upsertAtlasMap(camp.atlas, { name: "Secret Vault", scope: "dungeon", parentMapId: "region" }).atlas
    camp.atlas = upsertAtlasPin(camp.atlas, { mapId: "secret-vault", name: "Inner Sanctum", x: 50, y: 50, status: "hidden" }).atlas
    camp.atlas = upsertAtlasPin(camp.atlas, { mapId: "region", name: "Harlow Farm", x: 30, y: 40, status: "visited", childMapId: "secret-vault" }).atlas
    camp.atlas = upsertAtlasPin(camp.atlas, { mapId: "region", name: "Waterdeep", x: 70, y: 40, status: "known" }).atlas
    saveCampaign(camp)

    const payload = buildAtlasPayload()
    // Secret Vault has only hidden pins -> excluded from player map tabs and childMapId links!
    assert.deepEqual(payload.maps!.map(m => m.id), ["region"])
    const harlow = payload.activeMap!.pins.find(p => p.id === "harlow-farm")!
    const waterdeep = payload.activeMap!.pins.find(p => p.id === "waterdeep")!
    assert.equal("locationNotes" in harlow, false)
    assert.equal(harlow.locationDescription, "Stone-walled pasture farm.")
    assert.equal(harlow.childMapId, undefined)
    assert.deepEqual(harlow.npcsHere.map(n => n.name), ["Kesh"])
    assert.deepEqual(waterdeep.npcsHere.map(n => n.name), ["Traveler"])

    // Tab polling with explicit mapId honors sinceHash (no infinite re-render!)
    const tabFirst = buildAtlasPayload({ mapId: "region", fallbackToActive: true })
    const tabSame = buildAtlasPayload({ mapId: "region", sinceHash: tabFirst.hash, fallbackToActive: true })
    assert.equal(tabSame.unchanged, true)

    // Stale mapId after campaign switch falls back cleanly when fallbackToActive is true
    const fallback = buildAtlasPayload({ mapId: "deleted-old-campaign-map", fallbackToActive: true })
    assert.equal(fallback.activeMap!.id, "region")
  })
})
