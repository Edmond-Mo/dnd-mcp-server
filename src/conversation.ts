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

function formatMechanicsFooter(blocks: { text: string; sourceTool: string }[]): string | null {
  const lines: string[] = []
  for (const block of blocks) {
    const parts = block.text
      .split(/\r?\n|\s*\|\s*/)
      .map(part => part.trim())
      .filter(part => part.length > 0 && !HARPTOS_TIMESTAMP_RE.test(part))
    for (const part of parts) {
      const isSecret = block.sourceTool === "reveal_secret" || /^secret\b/i.test(part)
      const icon = isSecret ? "🗝️" : "🎲"
      lines.push(`> ${icon} *${escapeMarkdown(part)}*`)
    }
  }
  return lines.length > 0 ? lines.join("  \n") : null
}

export class ConversationTurn {
  readonly id = randomUUID()
  private readonly options: z.output<typeof conversationOptionsSchema>
  private readonly speakers: string[]
  private readonly accepted: { speaker: string; text: string }[] = []
  private closed = false

  constructor(roster: Character[], options: ConversationOptions) {
    this.options = conversationOptionsSchema.parse(options)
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
    const mechanicsBlocks = blocks.filter((b): b is Extract<typeof blocks[number], { kind: "mechanics" }> => b.kind === "mechanics")
    let index = 0
    const storyParagraphs = storyBlocks.map((block, position) => {
      if (block.kind === "companion") {
        const line = spoken[index++]
        if (!line || identity(block.speaker) !== identity(line.speaker)) throw new Error("Render accepted companion dialogue exactly once in speaking order.")
        return `**${escapeMarkdown(line.speaker)}:** ${escapeMarkdown(line.text)}`
      }
      if (block.kind === "prompt" && position !== storyBlocks.length - 1) throw new Error("A player prompt must end the scene.")
      if (block.kind === "rules") return `**Rules:** ${escapeMarkdown(block.text)}`
      return escapeProse(block.text)
    })
    if (index !== spoken.length) throw new Error("Include every accepted spoken line; silence needs no block.")
    const footer = formatMechanicsFooter(mechanicsBlocks)
    if (storyParagraphs.length === 0 && !footer) {
      throw new Error("Scene has nothing to display (timestamps are omitted; include narration or a real roll).")
    }
    const sections = [
      ...(storyParagraphs.length > 0 ? [storyParagraphs.join("\n\n")] : []),
      ...(footer ? [storyParagraphs.length > 0 ? `---\n\n${footer}` : footer] : []),
    ]
    const markdown = sections.join("\n\n")
    if (markdown.length > 6000) throw new Error("Keep the scene short: maximum 6000 rendered characters.")
    this.closed = true
    return { turnId: this.id, markdown, awaitingPlayer: true,
      nextStep: "Display this scene, then stop for the player's message. Do not advance their choices." }
  }
}
