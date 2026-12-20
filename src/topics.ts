/**
 * Session-zero safety for the generators: the fixed content-topic list (lore/content-topics.json) and the one filter every
 * rolled table goes through. A row tagged with a line's topic is never rolled; one tagged with a veil's topic comes back
 * `offscreen: true`, for the DM to narrate around. Free-text lines and veils reach the DM as `constraints`, never the filter.
 * No MCP/transport imports.
 */

import path from "path"
import { fileURLToPath } from "url"
import { readJson } from "./atomicWrite.js"

export interface ContentTopic {
  id: string
  label: string
}

let topics: ContentTopic[] | undefined
export function contentTopics(): ContentTopic[] {
  topics ??= readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), "../lore/content-topics.json"))
  return topics!
}

/** The topic an entry names, by id or label ("harm-to-children", "Harm to children"), or undefined for free text. */
export function topicNamed(entry: string): string | undefined {
  const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, " ")
  return contentTopics().find(t => norm(t.id) === norm(entry) || norm(t.label) === norm(entry))?.id
}

/** Splits session-zero entries into known topic ids and free text. */
export function splitTopics(entries: string[]): { topics: string[]; free: string[] } {
  const ids = entries.map(topicNamed)
  return { topics: [...new Set(ids.filter((id): id is string => !!id))], free: entries.filter((_, i) => !ids[i]) }
}

/** What the generators match on: the topic ids that are lines and veils. */
export interface TopicLimits {
  lineTopics?: string[]
  veilTopics?: string[]
}

/** Rows a generator may roll: none tagged with a line's topic; one tagged with a veil's topic marked offscreen. */
export function withinLimits<T extends { topics?: string[] }>(rows: T[], limits: TopicLimits | undefined): (T & { offscreen?: true })[] {
  const lines = new Set(limits?.lineTopics ?? [])
  const veils = new Set(limits?.veilTopics ?? [])
  if (lines.size === 0 && veils.size === 0) return rows
  return rows
    .filter(r => !r.topics?.some(t => lines.has(t)))
    .map(r => (r.topics?.some(t => veils.has(t)) ? { ...r, offscreen: true as const } : r))
}
