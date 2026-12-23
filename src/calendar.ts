/**
 * Forgotten Realms Calendar of Harptos (Dalereckoning, DR).
 *
 * Canonical structure:
 * - 12 months of 30 days each (3 tendays of 10 days per month) = 360 days
 * - 5 annual festival days (Midwinter, Greengrass, Midsummer, Highharvestide, The Feast of the Moon) = 365 days
 * - Shieldmeet leap festival immediately after Midsummer every 4 years (year % 4 === 0) = 366 days
 *
 * Pure module: no MCP, campaign, or filesystem imports.
 */

export type HarptosSeason = "Winter" | "Spring" | "Summer" | "Autumn"

export type TimeOfDayPhase =
  | "Midnight"
  | "Late Night"
  | "Dawn"
  | "Morning"
  | "Highsun"
  | "Afternoon"
  | "Dusk"
  | "Evening"
  | "Night"

export const ADVANCE_UNTIL_TARGETS = [
  "dawn",
  "morning",
  "highsun",
  "afternoon",
  "dusk",
  "evening",
  "night",
  "midnight",
] as const

export type AdvanceUntilTarget = (typeof ADVANCE_UNTIL_TARGETS)[number]

const TARGET_HOUR: Record<AdvanceUntilTarget, number> = {
  dawn: 6,
  morning: 8,
  highsun: 12,
  afternoon: 14,
  dusk: 18,
  evening: 20,
  night: 22,
  midnight: 0,
}

export interface HarptosMonthSpec {
  number: number
  name: string
  alias: string
  season: HarptosSeason
  days: 30
  specialDay?: { day: number; label: string }
}

export interface HarptosFestivalSpec {
  name: string
  aliases: string[]
  season: HarptosSeason
  leapOnly?: boolean
}

export const HARPTOS_MONTHS: readonly HarptosMonthSpec[] = [
  { number: 1, name: "Hammer", alias: "Deepwinter", season: "Winter", days: 30 },
  { number: 2, name: "Alturiak", alias: "The Claw of Winter", season: "Winter", days: 30 },
  { number: 3, name: "Ches", alias: "The Claw of the Sunsets", season: "Spring", days: 30, specialDay: { day: 19, label: "Spring Equinox" } },
  { number: 4, name: "Tarsakh", alias: "The Claw of the Storms", season: "Spring", days: 30 },
  { number: 5, name: "Mirtul", alias: "The Melting", season: "Spring", days: 30 },
  { number: 6, name: "Kythorn", alias: "The Time of Flowers", season: "Summer", days: 30, specialDay: { day: 20, label: "Summer Solstice" } },
  { number: 7, name: "Flamerule", alias: "Summertide", season: "Summer", days: 30 },
  { number: 8, name: "Eleasis", alias: "Highsun", season: "Summer", days: 30 },
  { number: 9, name: "Eleint", alias: "The Fading", season: "Autumn", days: 30, specialDay: { day: 21, label: "Autumn Equinox" } },
  { number: 10, name: "Marpenoth", alias: "Leaffall", season: "Autumn", days: 30 },
  { number: 11, name: "Uktar", alias: "The Rotting", season: "Autumn", days: 30 },
  { number: 12, name: "Nightal", alias: "The Drawing Down", season: "Winter", days: 30, specialDay: { day: 20, label: "Winter Solstice" } },
] as const

export const HARPTOS_FESTIVALS: readonly HarptosFestivalSpec[] = [
  { name: "Midwinter", aliases: ["Deadwinter Day"], season: "Winter" },
  { name: "Greengrass", aliases: [], season: "Spring" },
  { name: "Midsummer", aliases: [], season: "Summer" },
  { name: "Shieldmeet", aliases: [], season: "Summer", leapOnly: true },
  { name: "Highharvestide", aliases: [], season: "Autumn" },
  { name: "The Feast of the Moon", aliases: ["Feast of the Moon"], season: "Autumn" },
] as const

/** Ordered segments of a Harptos year (months interleaved with their annual/leap festivals). */
type YearSegment =
  | { kind: "month"; month: HarptosMonthSpec }
  | { kind: "festival"; festival: HarptosFestivalSpec }

const YEAR_LAYOUT: readonly YearSegment[] = [
  { kind: "month", month: HARPTOS_MONTHS[0] }, // Hammer
  { kind: "festival", festival: HARPTOS_FESTIVALS[0] }, // Midwinter
  { kind: "month", month: HARPTOS_MONTHS[1] }, // Alturiak
  { kind: "month", month: HARPTOS_MONTHS[2] }, // Ches
  { kind: "month", month: HARPTOS_MONTHS[3] }, // Tarsakh
  { kind: "festival", festival: HARPTOS_FESTIVALS[1] }, // Greengrass
  { kind: "month", month: HARPTOS_MONTHS[4] }, // Mirtul
  { kind: "month", month: HARPTOS_MONTHS[5] }, // Kythorn
  { kind: "month", month: HARPTOS_MONTHS[6] }, // Flamerule
  { kind: "festival", festival: HARPTOS_FESTIVALS[2] }, // Midsummer
  { kind: "festival", festival: HARPTOS_FESTIVALS[3] }, // Shieldmeet (leapOnly)
  { kind: "month", month: HARPTOS_MONTHS[7] }, // Eleasis
  { kind: "month", month: HARPTOS_MONTHS[8] }, // Eleint
  { kind: "festival", festival: HARPTOS_FESTIVALS[4] }, // Highharvestide
  { kind: "month", month: HARPTOS_MONTHS[9] }, // Marpenoth
  { kind: "month", month: HARPTOS_MONTHS[10] }, // Uktar
  { kind: "festival", festival: HARPTOS_FESTIVALS[5] }, // The Feast of the Moon
  { kind: "month", month: HARPTOS_MONTHS[11] }, // Nightal
]

export const DEFAULT_HARPTOS_YEAR = 1492

export interface WorldClock {
  /** Dalereckoning year (e.g. 1492). */
  year: number
  /** 1-indexed day within the Harptos year (1..365, or 1..366 on Shieldmeet leap years). */
  dayOfYear: number
  /** Hour of day, 0-23. */
  hour: number
  /** Minute of hour, 0-59. */
  minute: number
  /** Optional current weather or atmospheric note. */
  weather?: string
}

export interface WorldClockView {
  calendar: "Harptos"
  era: "DR"
  year: number
  isShieldmeetYear: boolean
  dayOfYear: number
  month: string | null
  monthNumber: number | null
  monthAlias: string | null
  day: number | null
  tenday: 1 | 2 | 3 | null
  festival: string | null
  specialDay?: string
  season: HarptosSeason
  hour: number
  minute: number
  timeOfDay: TimeOfDayPhase
  formatted: string
  weather?: string
}

export interface SetWorldClockInput {
  year?: number
  month?: string | number
  day?: number
  festival?: string
  hour?: number
  minute?: number
  weather?: string
}

export interface AdvanceWorldClockInput {
  minutes?: number
  hours?: number
  days?: number
  tendays?: number
  until?: AdvanceUntilTarget
  weather?: string
}

export interface AdvanceWorldClockResult {
  clock: WorldClock
  view: WorldClockView
  elapsedMinutes: number
  daysPassed: number
  crossedFestivals: string[]
  seasonChanged?: { from: HarptosSeason; to: HarptosSeason }
  yearChanged?: { from: number; to: number }
}

/** Shieldmeet falls every four years in Dalereckoning (years divisible by 4, e.g. 1488, 1492, 1496). */
export function isShieldmeetYear(year: number): boolean {
  return year % 4 === 0
}

export function daysInHarptosYear(year: number): number {
  return isShieldmeetYear(year) ? 366 : 365
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ")

/** Resolves a month by canonical name, common alias ("Leaffall"), or 1-12 number. */
export function resolveHarptosMonth(month: string | number): HarptosMonthSpec {
  if (typeof month === "number") {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new Error(`Harptos month number must be 1-12, got ${month}.`)
    }
    return HARPTOS_MONTHS[month - 1]
  }
  const key = norm(month)
  const asNum = Number(key)
  if (/^\d+$/.test(key) && Number.isInteger(asNum) && asNum >= 1 && asNum <= 12) {
    return HARPTOS_MONTHS[asNum - 1]
  }
  const found = HARPTOS_MONTHS.find(m => norm(m.name) === key || norm(m.alias) === key)
  if (!found) {
    throw new Error(
      `Unknown Harptos month "${month}". Valid months: ${HARPTOS_MONTHS.map(m => m.name).join(", ")} (or 1-12).`,
    )
  }
  return found
}

/** Resolves a Harptos festival day by canonical name or alias. */
export function resolveHarptosFestival(festival: string): HarptosFestivalSpec {
  const key = norm(festival)
  const found = HARPTOS_FESTIVALS.find(f => norm(f.name) === key || f.aliases.some(a => norm(a) === key))
  if (!found) {
    throw new Error(
      `Unknown Harptos festival "${festival}". Valid festivals: ${HARPTOS_FESTIVALS.map(f => f.name).join(", ")}.`,
    )
  }
  return found
}

/** Converts (year, monthNumber 1..12, day 1..30) to 1-indexed dayOfYear. */
export function dayOfYearForMonthDay(year: number, monthNumber: number, day: number): number {
  if (!Number.isInteger(day) || day < 1 || day > 30) {
    throw new Error(`Harptos day must be a whole number from 1 to 30, got ${day}.`)
  }
  const leap = isShieldmeetYear(year)
  let offset = 0
  for (const seg of YEAR_LAYOUT) {
    if (seg.kind === "festival") {
      if (seg.festival.leapOnly && !leap) continue
      offset += 1
    } else {
      if (seg.month.number === monthNumber) return offset + day
      offset += seg.month.days
    }
  }
  throw new Error(`Invalid Harptos month number ${monthNumber}.`)
}

/** Converts (year, festivalName) to 1-indexed dayOfYear. Throws if Shieldmeet is requested on a non-leap year. */
export function dayOfYearForFestival(year: number, festival: HarptosFestivalSpec): number {
  const leap = isShieldmeetYear(year)
  if (festival.leapOnly && !leap) {
    const prev = year - (((year % 4) + 4) % 4)
    const next = prev + 4
    throw new Error(`Shieldmeet only occurs on leap years (divisible by 4); ${year} DR is not a Shieldmeet year (nearest: ${prev} DR, ${next} DR).`)
  }
  let offset = 0
  for (const seg of YEAR_LAYOUT) {
    if (seg.kind === "festival") {
      if (seg.festival.leapOnly && !leap) continue
      offset += 1
      if (seg.festival.name === festival.name) return offset
    } else {
      offset += seg.month.days
    }
  }
  throw new Error(`Unknown festival "${festival.name}".`)
}

/** Decodes a (year, dayOfYear) pair into its Harptos month/day or festival and season. */
export function decodeHarptosDate(year: number, dayOfYear: number): {
  month: HarptosMonthSpec | null
  day: number | null
  tenday: 1 | 2 | 3 | null
  festival: HarptosFestivalSpec | null
  specialDay?: string
  season: HarptosSeason
} {
  const maxDay = daysInHarptosYear(year)
  const clamped = Math.min(maxDay, Math.max(1, Math.round(dayOfYear)))
  const leap = isShieldmeetYear(year)
  let remaining = clamped
  for (const seg of YEAR_LAYOUT) {
    if (seg.kind === "festival") {
      if (seg.festival.leapOnly && !leap) continue
      if (remaining === 1) {
        return { month: null, day: null, tenday: null, festival: seg.festival, season: seg.festival.season }
      }
      remaining -= 1
    } else {
      if (remaining <= seg.month.days) {
        const day = remaining
        const tenday = (Math.floor((day - 1) / 10) + 1) as 1 | 2 | 3
        const specialDay = seg.month.specialDay?.day === day ? seg.month.specialDay.label : undefined
        return {
          month: seg.month,
          day,
          tenday,
          festival: null,
          ...(specialDay ? { specialDay } : {}),
          season: seg.month.season,
        }
      }
      remaining -= seg.month.days
    }
  }
  // Unreachable given clamping above, fallback to last day of Nightal.
  const nightal = HARPTOS_MONTHS[11]
  return { month: nightal, day: 30, tenday: 3, festival: null, season: nightal.season }
}

export function timeOfDayPhase(hour: number): TimeOfDayPhase {
  if (hour === 0) return "Midnight"
  if (hour <= 4) return "Late Night"
  if (hour <= 6) return "Dawn"
  if (hour <= 11) return "Morning"
  if (hour === 12) return "Highsun"
  if (hour <= 16) return "Afternoon"
  if (hour <= 18) return "Dusk"
  if (hour <= 21) return "Evening"
  return "Night"
}

const pad2 = (n: number) => String(n).padStart(2, "0")

export function worldClockView(clock: WorldClock): WorldClockView {
  const decoded = decodeHarptosDate(clock.year, clock.dayOfYear)
  const phase = timeOfDayPhase(clock.hour)
  const timeStr = `${pad2(clock.hour)}:${pad2(clock.minute)}`
  const datePart = decoded.festival
    ? `${decoded.festival.name}, ${clock.year} DR`
    : `${decoded.day} ${decoded.month!.name} (${decoded.month!.alias}), ${clock.year} DR`
  const specialSuffix = decoded.specialDay ? `, ${decoded.specialDay}` : ""
  const formatted = `${datePart} — ${timeStr} (${phase}, ${decoded.season}${specialSuffix})`
  return {
    calendar: "Harptos",
    era: "DR",
    year: clock.year,
    isShieldmeetYear: isShieldmeetYear(clock.year),
    dayOfYear: clock.dayOfYear,
    month: decoded.month?.name ?? null,
    monthNumber: decoded.month?.number ?? null,
    monthAlias: decoded.month?.alias ?? null,
    day: decoded.day,
    tenday: decoded.tenday,
    festival: decoded.festival?.name ?? null,
    ...(decoded.specialDay ? { specialDay: decoded.specialDay } : {}),
    season: decoded.season,
    hour: clock.hour,
    minute: clock.minute,
    timeOfDay: phase,
    formatted,
    ...(clock.weather ? { weather: clock.weather } : {}),
  }
}

/** Makes a saved WorldClock safe to use; returns undefined if absent/invalid. */
export function normalizeWorldClock(raw: Partial<WorldClock> | undefined): WorldClock | undefined {
  if (!raw || typeof raw !== "object") return undefined
  if (typeof raw.year !== "number" || !Number.isFinite(raw.year)) return undefined
  if (typeof raw.dayOfYear !== "number" || !Number.isFinite(raw.dayOfYear)) return undefined
  const year = Math.round(raw.year)
  const dayOfYear = Math.min(daysInHarptosYear(year), Math.max(1, Math.round(raw.dayOfYear)))
  const hour = typeof raw.hour === "number" && Number.isFinite(raw.hour) ? Math.min(23, Math.max(0, Math.round(raw.hour))) : 0
  const minute = typeof raw.minute === "number" && Number.isFinite(raw.minute) ? Math.min(59, Math.max(0, Math.round(raw.minute))) : 0
  const weather = typeof raw.weather === "string" && raw.weather.trim() ? raw.weather.trim() : undefined
  return { year, dayOfYear, hour, minute, ...(weather ? { weather } : {}) }
}

/**
 * Creates or updates a WorldClock from Harptos inputs (month+day OR festival, year, hour, minute, weather).
 * When `existing` is provided, omitted fields keep their current values (changing only `year` preserves the
 * month/day or festival, unless `existing` is on Shieldmeet and the new year isn't a Shieldmeet year).
 */
export function setWorldClock(existing: WorldClock | undefined, input: SetWorldClockInput): WorldClock {
  if (input.festival !== undefined && (input.month !== undefined || input.day !== undefined)) {
    throw new Error("Pass either festival OR month/day, not both.")
  }
  if (input.year !== undefined && !Number.isInteger(input.year)) {
    throw new Error(`year must be a whole number, got ${input.year}.`)
  }
  if (input.hour !== undefined && (!Number.isInteger(input.hour) || input.hour < 0 || input.hour > 23)) {
    throw new Error(`hour must be a whole number from 0 to 23, got ${input.hour}.`)
  }
  if (input.minute !== undefined && (!Number.isInteger(input.minute) || input.minute < 0 || input.minute > 59)) {
    throw new Error(`minute must be a whole number from 0 to 59, got ${input.minute}.`)
  }

  const year = input.year ?? existing?.year ?? DEFAULT_HARPTOS_YEAR

  let dayOfYear: number
  if (input.festival !== undefined) {
    const fest = resolveHarptosFestival(input.festival)
    dayOfYear = dayOfYearForFestival(year, fest)
  } else if (input.month !== undefined) {
    const monthSpec = resolveHarptosMonth(input.month)
    const day = input.day ?? 1
    dayOfYear = dayOfYearForMonthDay(year, monthSpec.number, day)
  } else if (input.day !== undefined) {
    if (!existing) {
      throw new Error("Pass month (or festival) when initializing the clock with day.")
    }
    const decoded = decodeHarptosDate(existing.year, existing.dayOfYear)
    if (!decoded.month) {
      throw new Error(`Current date is festival day "${decoded.festival!.name}"; pass a month alongside day.`)
    }
    dayOfYear = dayOfYearForMonthDay(year, decoded.month.number, input.day)
  } else if (existing) {
    if (year === existing.year) {
      dayOfYear = existing.dayOfYear
    } else {
      // Preserve the calendar date (month/day or festival) across leap/non-leap year change.
      const decoded = decodeHarptosDate(existing.year, existing.dayOfYear)
      dayOfYear = decoded.festival
        ? dayOfYearForFestival(year, decoded.festival)
        : dayOfYearForMonthDay(year, decoded.month!.number, decoded.day!)
    }
  } else {
    // Fresh clock with no date specified: default to 1 Hammer (start of year).
    dayOfYear = 1
  }

  const hour = input.hour ?? existing?.hour ?? 8
  const minute = input.minute !== undefined ? input.minute : input.hour !== undefined ? 0 : (existing?.minute ?? 0)

  let weather = existing?.weather
  if (input.weather !== undefined) {
    const trimmed = input.weather.trim()
    weather = trimmed || undefined
  }

  return { year, dayOfYear, hour, minute, ...(weather ? { weather } : {}) }
}

/** Advances an existing WorldClock strictly forward by minutes/hours/days/tendays OR until a named time of day. */
export function advanceWorldClock(clock: WorldClock, input: AdvanceWorldClockInput): AdvanceWorldClockResult {
  const hasNumeric =
    input.minutes !== undefined ||
    input.hours !== undefined ||
    input.days !== undefined ||
    input.tendays !== undefined

  if (input.until !== undefined && hasNumeric) {
    throw new Error("Pass either `until` OR numeric durations (minutes/hours/days/tendays), not both.")
  }

  const checkNonNegInt = (name: string, value: number | undefined): number => {
    if (value === undefined) return 0
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`${name} must be a non-negative whole number, got ${value}.`)
    }
    return value
  }

  let elapsedMinutes: number
  if (input.until !== undefined) {
    const targetMinutes = TARGET_HOUR[input.until] * 60
    const currentMinutes = clock.hour * 60 + clock.minute
    elapsedMinutes = targetMinutes > currentMinutes
      ? targetMinutes - currentMinutes
      : 24 * 60 - currentMinutes + targetMinutes
  } else {
    const minutes = checkNonNegInt("minutes", input.minutes)
    const hours = checkNonNegInt("hours", input.hours)
    const days = checkNonNegInt("days", input.days)
    const tendays = checkNonNegInt("tendays", input.tendays)
    elapsedMinutes = minutes + hours * 60 + (days + tendays * 10) * 24 * 60
    if (elapsedMinutes <= 0) {
      throw new Error("Advance must move time forward by at least 1 minute (pass minutes, hours, days, tendays, or until).")
    }
  }

  const startDecoded = decodeHarptosDate(clock.year, clock.dayOfYear)
  const totalMinutes = clock.hour * 60 + clock.minute + elapsedMinutes
  const daysPassed = Math.floor(totalMinutes / (24 * 60))
  const remMinutes = totalMinutes % (24 * 60)
  const hour = Math.floor(remMinutes / 60)
  const minute = remMinutes % 60

  let year = clock.year
  let dayOfYear = clock.dayOfYear
  const crossedFestivals: string[] = []

  // Step day-by-day to collect crossed festivals cleanly; for huge multi-decade jumps, align to day 1 first then skip whole years.
  let remainingDays = daysPassed
  if (remainingDays > 3660) {
    const toNextYear = daysInHarptosYear(year) - dayOfYear + 1
    if (remainingDays >= toNextYear) {
      remainingDays -= toNextYear
      year += 1
      dayOfYear = 1
    }
    while (remainingDays >= daysInHarptosYear(year)) {
      remainingDays -= daysInHarptosYear(year)
      year += 1
    }
  }
  while (remainingDays > 0) {
    dayOfYear += 1
    if (dayOfYear > daysInHarptosYear(year)) {
      dayOfYear = 1
      year += 1
    }
    const d = decodeHarptosDate(year, dayOfYear)
    if (d.festival) crossedFestivals.push(`${d.festival.name}, ${year} DR`)
    remainingDays -= 1
  }

  let weather = clock.weather
  if (input.weather !== undefined) {
    const trimmed = input.weather.trim()
    weather = trimmed || undefined
  }

  const nextClock: WorldClock = { year, dayOfYear, hour, minute, ...(weather ? { weather } : {}) }
  const nextDecoded = decodeHarptosDate(nextClock.year, nextClock.dayOfYear)

  return {
    clock: nextClock,
    view: worldClockView(nextClock),
    elapsedMinutes,
    daysPassed,
    crossedFestivals,
    ...(nextDecoded.season !== startDecoded.season
      ? { seasonChanged: { from: startDecoded.season, to: nextDecoded.season } }
      : {}),
    ...(nextClock.year !== clock.year ? { yearChanged: { from: clock.year, to: nextClock.year } } : {}),
  }
}
