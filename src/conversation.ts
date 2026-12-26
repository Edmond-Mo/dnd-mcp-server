/** Conversation pacing and presentation. No dice, storage, or host-agent dependencies. */
import { randomUUID } from "node:crypto"
import { z } from "zod"
import type { Character } from "./character.js"

const text = z.string().trim().min(1).max(2000)
export const publicLineSchema = z.object({ speaker: z.string().trim().min(1).max(100), text }).strict()
export const conversationOptionsSchema = z.object({
  mode: z.enum(["dialogue", "action", "combat", "rules"]).default("dialogue"),
  addressedTo: z.string().trim().min(1).optional(),
  relevantCompanions: z.array(z.string().trim().min(1)).max(20).default([]),
  actionResolved: z.boolean().default(false),
  actingCharacter: z.string().optional(),
  recentExchange: z.array(publicLineSchema).max(12).default([]),
  delivery: z.enum(["agents", "dm"]).default("agents"),
  fallbackConfirmed: z.boolean().default(false),
}).strict()
export type ConversationOptions = z.input<typeof conversationOptionsSchema>

export const sceneBlockSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("narration"), text }).strict(),
  z.object({ kind: z.literal("companion"), speaker: z.string().min(1) }).strict(),
  z.object({ kind: z.literal("mechanics"), text, sourceTool: z.string().trim().min(1) }).strict(),
  z.object({ kind: z.literal("rules"), text }).strict(),
  z.object({ kind: z.literal("prompt"), text }).strict(),
])

const identity = (name: string) => name.trim().toLowerCase()
const escapeMarkdown = (value: string) => value.replace(/[\\`*_[\]<>#]/g, "\\$&")
/** Light sanitization for DM narration/prompts: prevents raw HTML tags or accidental headings while preserving natural inline emphasis. */
const escapeProse = (value: string) => value.replace(/[<>]/g, "\\$&").replace(/^(#+)\s/gm, "\\$1 ")

/** Matches pure Forgotten Realms Calendar of Harptos timestamps (shown live on the side panel, omitted from chat turns). */
const HARPTOS_TIMESTAMP_RE =
  /^(?:(?:time|date|clock)\s*:\s*)?(?:\d{1,2}\s+)?[A-Za-z][A-Za-z' -]*(?:\s*\([^)]+\))?,?\s+\d{1,4}\s*DR(?:\s*[—–-]\s*\d{1,2}:\d{2}(?:\s*[AP]M)?(?:\s*\([^)]+\))?)?(?:\s*[·•—–-]\s*[^|]+)?$/i

function qualitativeWoundLabel(hp: number, maxHp: number): string {
  if (hp <= 0) return "Down"
  if (hp >= maxHp) return "Healthy"
  const ratio = maxHp > 0 ? hp / maxHp : 0
  if (ratio <= 0.25) return "Critical"
  if (ratio <= 0.5) return "Bloodied"
  return "Wounded"
}

/**
 * Deterministic tabletop-mode safety net for chat roll footers:
 * strips DM-only parentheticals, masks unlearned enemy AC / enemy exact HP fractions /
 * enemy attack & save modifiers and dice formulas, while keeping party rolls & HP transparent.
 */
export function sanitizeMechanicsForPlayer(raw: string, partyNames: ReadonlySet<string>): string {
  const isPartyName = (name: string) => partyNames.has(identity(name))
  let out = raw.trim()

  // 1. Strip DM-only parenthetical notes
  out = out.replace(/\s*\((?:not applied, DM's call:[^)]*|the hit has an extra effect:[^)]*|Blood Frenzy:[^)]*)\)/gi, "")

  // 2. Mask enemy-initiated attack roll details (hide enemy d20+mod & weapon damage dice)
  const atkMatch = out.match(/^(.+?)\s+attacks\s+([^:]+):\s*(.+)$/i)
  if (atkMatch) {
    const [, attackerRaw, targetRaw, rest] = atkMatch
    const attacker = attackerRaw.trim()
    const target = targetRaw.trim()
    if (!isPartyName(attacker)) {
      const arrowIdx = rest.indexOf("→")
      if (arrowIdx >= 0) {
        let afterArrow = rest.slice(arrowIdx + 1).trim()
        // Strip enemy weapon damage dice breakdown like "6 (1d6+1: [4] + 1)" -> "6"
        afterArrow = afterArrow.replace(/(\d+(?:\s+crit)?)\s*\([^)]*\)/g, "$1")
        out = `${attacker} attacks ${target} → ${afterArrow}`
      }
    } else if (!isPartyName(target)) {
      // Party attacking an enemy: keep party's d20+mod and dice, hide "vs AC N"
      out = `${attacker} attacks ${target}: ${rest.replace(/\s+vs\s+AC\s+\d+/i, "")}`
    }
  }

  // 3. Mask enemy saving throws (hide enemy d20+mod and DC)
  const saveMatch = out.match(/^(.+?)\s+(str|dex|con|int|wis|cha)\s+save\b([^:]*):\s*(.+)$/i)
  if (saveMatch) {
    const [, actorRaw, abil, vsPart, rest] = saveMatch
    const actor = actorRaw.trim()
    if (!isPartyName(actor)) {
      const arrowIdx = rest.indexOf("→")
      if (arrowIdx >= 0) {
        let afterArrow = rest.slice(arrowIdx + 1).trim()
        afterArrow = afterArrow.replace(/\s+of\s+\d+(?:\s+crit)?\s*\([^)]*\)(?:\s*\+\s*\d+(?:\s+crit)?\s*\([^)]*\))*/gi, "")
        out = `${actor} ${abil.toUpperCase()} save${vsPart} → ${afterArrow}`
      }
    } else {
      // Party saving against enemy effect: keep party's d20+mod, hide enemy DC and raw enemy dice formula after "of ..."
      const cleanedRest = rest
        .replace(/\s+vs\s+DC\s+\d+/i, "")
        .replace(/\s+of\s+\d+(?:\s+crit)?\s*\([^)]*\)(?:\s*\+\s*\d+(?:\s+crit)?\s*\([^)]*\))*/gi, "")
      out = `${actor} ${abil.toUpperCase()} save${vsPart}: ${cleanedRest}`
    }
  }

  // 4. Mask enemy exact HP readouts ("Goblin: 3/7 HP, bloodied" -> "Goblin (Bloodied)")
  out = out.replace(
    /((?:^|[→;]\s*))([^→:;]+?):\s*(\d+)\/(\d+)\s*HP(?:,\s*(?:bloodied|down))?/gi,
    (match, prefix: string, nameRaw: string, cur: string, max: string) => {
      const name = nameRaw.trim()
      if (isPartyName(name)) return match
      return `${prefix}${name} (${qualitativeWoundLabel(Number(cur), Number(max))})`
    },
  )

  // 5. Mask trailing enemy "(3/7)" or "(3/7 HP)" fractions after a non-party name
  out = out.replace(
    /\b([A-Z][A-Za-z0-9' -]{0,40}?)\s*\((\d+)\/(\d+)(?:\s*HP)?\)/g,
    (match, nameRaw: string, cur: string, max: string) => {
      const name = nameRaw.trim()
      if (isPartyName(name)) return match
      return `${name} (${qualitativeWoundLabel(Number(cur), Number(max))})`
    },
  )

  return out.replace(/\s{2,}/g, " ").trim()
}

function formatMechanicsCallout(blocks: { text: string; sourceTool: string }[], partyNames: ReadonlySet<string>): string | null {
  const lines: string[] = []
  for (const block of blocks) {
    const parts = block.text
      .split(/\r?\n|\s*\|\s*/)
      .map(part => part.trim())
      .filter(part => part.length > 0 && !HARPTOS_TIMESTAMP_RE.test(part))
    for (const part of parts) {
      const isSecret = block.sourceTool === "reveal_secret" || /^secret\b/i.test(part)
      const icon = isSecret ? "🗝️" : "🎲"
      const display = isSecret ? part : sanitizeMechanicsForPlayer(part, partyNames)
      lines.push(`> ${icon} *${escapeMarkdown(display)}*`)
    }
  }
  return lines.length > 0 ? lines.join("  \n") : null
}

export class ConversationTurn {
  readonly id = randomUUID()
  private readonly options: z.output<typeof conversationOptionsSchema>
  private readonly partyNames: Set<string>
  private readonly speakers: string[]
  private readonly accepted: { speaker: string; text: string }[] = []
  private closed = false

  constructor(roster: Character[], options: ConversationOptions) {
    this.options = conversationOptionsSchema.parse(options)
    this.partyNames = new Set(roster.map(c => identity(c.name)))
    if (this.options.delivery === "dm" && !this.options.fallbackConfirmed) {
      throw new Error("Direct DM roleplay requires the player's confirmed fallback choice.")
    }
    const eligible = roster.filter(c => !c.isPlayerCharacter && c.persona?.voice.trim())
    let candidates = this.options.relevantCompanions
    if (this.options.mode === "rules" || (this.options.mode === "action" && !this.options.actionResolved)) candidates = []
    else if (this.options.mode === "combat") candidates = this.options.actingCharacter ? [this.options.actingCharacter] : []
    else if (this.options.addressedTo) candidates = [this.options.addressedTo]
    this.speakers = [...new Set(candidates.map(name => eligible.find(c => identity(c.name) === identity(name))?.name)
      .filter((name): name is string => name !== undefined))].slice(0, 2)
  }

  get plan() {
    return { turnId: this.id, mode: this.options.mode, delivery: this.options.delivery, speakers: [...this.speakers],
      nextSpeaker: this.speakers[this.accepted.length] ?? null,
      resolvePlayerActionFirst: this.options.mode === "action" && !this.options.actionResolved,
      awaitingPlayerAfterScene: true, closed: this.closed }
  }

  contextFor(name: string) {
    if (this.closed) throw new Error("Conversation turn is closed; wait for player input before beginning another.")
    if (identity(name) !== identity(this.speakers[this.accepted.length] ?? "")) throw new Error("Only the next speaker in the conversation plan may respond.")
    // Only public dialogue enters the next agent's context. Never copy intent or rationale.
    return structuredClone([...this.options.recentExchange, ...this.accepted.filter(line => line.text.trim())].slice(-12))
  }

  accept(name: string, dialogue: string) {
    this.contextFor(name)
    this.accepted.push({ speaker: this.speakers[this.accepted.length], text: z.string().max(2000).parse(dialogue) })
  }

  render(rawBlocks: unknown) {
    if (this.closed) throw new Error("Conversation turn is closed.")
    if (this.accepted.length !== this.speakers.length) throw new Error("Finish the remaining speakers before rendering the scene.")
    const blocks = z.array(sceneBlockSchema).min(1).max(12).parse(rawBlocks)
    const spoken = this.accepted.filter(line => line.text.trim())
    const storyBlocks = blocks.filter(b => b.kind !== "mechanics")
    let speakerIndex = 0
    let storyPos = 0

    // Keep story first, and attach each mechanics callout inline directly beneath the beat it resolved.
    // Any mechanics block placed before the first story block is deferred until right after that first story block.
    const sections: string[] = []
    const leadingMechanics: Extract<typeof blocks[number], { kind: "mechanics" }>[] = []
    let seenStory = false

    for (const block of blocks) {
      if (block.kind === "mechanics") {
        if (!seenStory) {
          leadingMechanics.push(block)
        } else {
          const callout = formatMechanicsCallout([block], this.partyNames)
          if (callout) sections.push(callout)
        }
        continue
      }
      if (block.kind === "companion") {
        const line = spoken[speakerIndex++]
        if (!line || identity(block.speaker) !== identity(line.speaker)) throw new Error("Render accepted companion dialogue exactly once in speaking order.")
        sections.push(`**${escapeMarkdown(line.speaker)}:** ${escapeMarkdown(line.text)}`)
      } else if (block.kind === "prompt") {
        if (storyPos !== storyBlocks.length - 1) throw new Error("A player prompt must end the scene.")
        sections.push(escapeProse(block.text))
      } else if (block.kind === "rules") {
        sections.push(`**Rules:** ${escapeMarkdown(block.text)}`)
      } else {
        sections.push(escapeProse(block.text))
      }
      storyPos++
      if (!seenStory) {
        seenStory = true
        if (leadingMechanics.length > 0) {
          const callout = formatMechanicsCallout(leadingMechanics, this.partyNames)
          if (callout) sections.push(callout)
          leadingMechanics.length = 0
        }
      }
    }
    if (speakerIndex !== spoken.length) throw new Error("Include every accepted spoken line; silence needs no block.")
    if (leadingMechanics.length > 0) {
      const callout = formatMechanicsCallout(leadingMechanics, this.partyNames)
      if (callout) sections.push(callout)
    }
    if (sections.length === 0) {
      throw new Error("Scene has nothing to display (timestamps are omitted; include narration or a real roll).")
    }
    const markdown = sections.join("\n\n")
    if (markdown.length > 6000) throw new Error("Keep the scene short: maximum 6000 rendered characters.")
    this.closed = true
    return { turnId: this.id, markdown, awaitingPlayer: true,
      nextStep: "Display this scene, then stop for the player's message. Do not advance their choices." }
  }
}
