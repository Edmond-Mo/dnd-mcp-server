import { describe, test } from "node:test"
import assert from "node:assert/strict"
import {
  advanceWorldClock,
  daysInHarptosYear,
  decodeHarptosDate,
  isShieldmeetYear,
  normalizeWorldClock,
  setWorldClock,
  worldClockView,
} from "./calendar.js"

describe("Calendar of Harptos (Forgotten Realms)", () => {
  test("leap years (Shieldmeet) occur every 4 years and add day 366", () => {
    assert.equal(isShieldmeetYear(1492), true)
    assert.equal(isShieldmeetYear(1496), true)
    assert.equal(isShieldmeetYear(1491), false)
    assert.equal(isShieldmeetYear(1493), false)
    assert.equal(daysInHarptosYear(1492), 366)
    assert.equal(daysInHarptosYear(1493), 365)
  })

  test("maps months by name, alias, and 1-12 number with tendays, seasons, and solstices/equinoxes", () => {
    const byName = setWorldClock(undefined, { year: 1492, month: "Marpenoth", day: 12, hour: 21, minute: 30, weather: "Cold fen fog" })
    const view = worldClockView(byName)
    assert.equal(view.calendar, "Harptos")
    assert.equal(view.era, "DR")
    assert.equal(view.month, "Marpenoth")
    assert.equal(view.monthNumber, 10)
    assert.equal(view.monthAlias, "Leaffall")
    assert.equal(view.day, 12)
    assert.equal(view.tenday, 2)
    assert.equal(view.festival, null)
    assert.equal(view.season, "Autumn")
    assert.equal(view.timeOfDay, "Evening")
    assert.equal(view.weather, "Cold fen fog")
    assert.equal(view.formatted, "12 Marpenoth (Leaffall), 1492 DR — 21:30 (Evening, Autumn)")

    const byAlias = setWorldClock(undefined, { year: 1492, month: "Leaffall", day: 12, hour: 21, minute: 30 })
    assert.equal(byAlias.dayOfYear, byName.dayOfYear)

    const byNum = setWorldClock(undefined, { year: 1492, month: 10, day: 12, hour: 21, minute: 30 })
    assert.equal(byNum.dayOfYear, byName.dayOfYear)

    // Equinox & solstice annotations
    assert.equal(worldClockView(setWorldClock(undefined, { year: 1492, month: "Ches", day: 19 })).specialDay, "Spring Equinox")
    assert.equal(worldClockView(setWorldClock(undefined, { year: 1492, month: "Kythorn", day: 20 })).specialDay, "Summer Solstice")
    assert.equal(worldClockView(setWorldClock(undefined, { year: 1492, month: "Eleint", day: 21 })).specialDay, "Autumn Equinox")
    assert.equal(worldClockView(setWorldClock(undefined, { year: 1492, month: "Nightal", day: 20 })).specialDay, "Winter Solstice")
  })

  test("handles annual festivals and Shieldmeet leap-year transition accurately", () => {
    // Leap year 1492: 30 Flamerule -> Midsummer -> Shieldmeet -> 1 Eleasis
    let clock = setWorldClock(undefined, { year: 1492, month: "Flamerule", day: 30, hour: 12 })
    let r = advanceWorldClock(clock, { days: 1 })
    assert.equal(r.view.festival, "Midsummer")
    assert.deepEqual(r.crossedFestivals, ["Midsummer, 1492 DR"])

    r = advanceWorldClock(r.clock, { days: 1 })
    assert.equal(r.view.festival, "Shieldmeet")
    assert.deepEqual(r.crossedFestivals, ["Shieldmeet, 1492 DR"])

    r = advanceWorldClock(r.clock, { days: 1 })
    assert.equal(r.view.month, "Eleasis")
    assert.equal(r.view.day, 1)

    // Non-leap year 1493: 30 Flamerule -> Midsummer -> 1 Eleasis (no Shieldmeet)
    clock = setWorldClock(undefined, { year: 1493, month: "Flamerule", day: 30, hour: 12 })
    r = advanceWorldClock(clock, { days: 1 })
    assert.equal(r.view.festival, "Midsummer")
    r = advanceWorldClock(r.clock, { days: 1 })
    assert.equal(r.view.month, "Eleasis")
    assert.equal(r.view.day, 1)

    // Rejects Shieldmeet on non-leap years
    assert.throws(() => setWorldClock(undefined, { year: 1493, festival: "Shieldmeet" }), /not a Shieldmeet year/)

    // Supports festival aliases
    const deadwinter = worldClockView(setWorldClock(undefined, { year: 1492, festival: "Deadwinter Day" }))
    assert.equal(deadwinter.festival, "Midwinter")
    const feast = worldClockView(setWorldClock(undefined, { year: 1492, festival: "Feast of the Moon" }))
    assert.equal(feast.festival, "The Feast of the Moon")
  })

  test("rolls across year boundaries, seasons, tendays, and multi-decade jumps cleanly", () => {
    const endOfYear = setWorldClock(undefined, { year: 1492, month: "Nightal", day: 30, hour: 22 })
    const nextDay = advanceWorldClock(endOfYear, { hours: 4 })
    assert.equal(nextDay.view.year, 1493)
    assert.equal(nextDay.view.month, "Hammer")
    assert.equal(nextDay.view.day, 1)
    assert.equal(nextDay.view.hour, 2)
    assert.deepEqual(nextDay.yearChanged, { from: 1492, to: 1493 })

    // Season change across Alturiak -> Ches (Winter -> Spring)
    const lateWinter = setWorldClock(undefined, { year: 1492, month: "Alturiak", day: 28, hour: 8 })
    const intoSpring = advanceWorldClock(lateWinter, { days: 5 })
    assert.equal(intoSpring.view.month, "Ches")
    assert.equal(intoSpring.view.day, 3)
    assert.deepEqual(intoSpring.seasonChanged, { from: "Winter", to: "Spring" })

    // Tenday = 10 days (crossing Highharvestide between 30 Eleint and 1 Marpenoth)
    const lateEleint = setWorldClock(undefined, { year: 1492, month: "Eleint", day: 25, hour: 9 })
    const afterTenday = advanceWorldClock(lateEleint, { tendays: 1 })
    assert.equal(afterTenday.view.month, "Marpenoth")
    assert.equal(afterTenday.view.day, 4) // 25 -> 26,27,28,29,30 (5), Highharvestide (6), Marpenoth 1,2,3,4 (10)
    assert.deepEqual(afterTenday.crossedFestivals, ["Highharvestide, 1492 DR"])

    // Huge multi-decade jump starting on day 366 of a leap year (regression check)
    const leapLastDay = setWorldClock(undefined, { year: 1492, month: "Nightal", day: 30, hour: 12 })
    assert.equal(leapLastDay.dayOfYear, 366)
    const farFuture = advanceWorldClock(leapLastDay, { days: 365 * 20 + 5 }) // exactly 20 years (5 Shieldmeets in 1493..1512)
    assert.equal(farFuture.view.year, 1512)
    assert.equal(farFuture.view.month, "Nightal")
    assert.equal(farFuture.view.day, 30)
  })

  test("advance until moves strictly forward to target time of day", () => {
    const evening = setWorldClock(undefined, { year: 1492, month: "Uktar", day: 5, hour: 21, minute: 15 })
    const toDawn = advanceWorldClock(evening, { until: "dawn" })
    assert.equal(toDawn.view.day, 6)
    assert.equal(toDawn.view.hour, 6)
    assert.equal(toDawn.view.minute, 0)
    assert.equal(toDawn.elapsedMinutes, 8 * 60 + 45)

    // Already at dawn -> jumps 24 hours to next dawn
    const nextDawn = advanceWorldClock(toDawn.clock, { until: "dawn" })
    assert.equal(nextDawn.view.day, 7)
    assert.equal(nextDawn.elapsedMinutes, 24 * 60)

    // Earlier same day -> jumps to target later same day
    const toHighsun = advanceWorldClock(toDawn.clock, { until: "highsun" })
    assert.equal(toHighsun.view.day, 6)
    assert.equal(toHighsun.view.hour, 12)
    assert.equal(toHighsun.elapsedMinutes, 6 * 60)
  })

  test("preserves existing fields on partial setWorldClock updates and validates bad input", () => {
    const c1 = setWorldClock(undefined, { year: 1492, month: "Mirtul", day: 15, hour: 14, minute: 45, weather: "Rain" })
    const c2 = setWorldClock(c1, { weather: "Clear skies" })
    assert.equal(c2.dayOfYear, c1.dayOfYear)
    assert.equal(c2.hour, 14)
    assert.equal(c2.minute, 45)
    assert.equal(c2.weather, "Clear skies")

    const c3 = setWorldClock(c2, { weather: "" })
    assert.equal(c3.weather, undefined)

    // Changing only year across leap boundary keeps month/day (not raw dayOfYear)
    const octLeap = setWorldClock(undefined, { year: 1492, month: "Marpenoth", day: 10, hour: 9 })
    const octNonLeap = setWorldClock(octLeap, { year: 1493 })
    const decoded = decodeHarptosDate(octNonLeap.year, octNonLeap.dayOfYear)
    assert.equal(decoded.month?.name, "Marpenoth")
    assert.equal(decoded.day, 10)
    assert.equal(octNonLeap.dayOfYear, octLeap.dayOfYear - 1)

    assert.throws(() => setWorldClock(undefined, { month: "Hammer", festival: "Midwinter" }), /not both/)
    assert.throws(() => advanceWorldClock(c1, { until: "dawn", hours: 2 }), /not both/)
    assert.throws(() => advanceWorldClock(c1, { hours: 0 }), /at least 1 minute/)
    assert.equal(normalizeWorldClock(undefined), undefined)
  })
})
