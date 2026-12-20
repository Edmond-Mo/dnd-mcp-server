/** Verify observable Claude Code trace evidence; a launch acknowledgement alone is not a reply. */
import assert from "node:assert/strict"
import { companionResponseSchema } from "../src/companionDispatch.js"

interface TraceBlock {
  type: string
  text?: string
  id?: string
  name?: string
  input?: { subagent_type?: string }
  tool_use_id?: string
  is_error?: boolean
  content?: string | { type: string; text?: string }[]
}
export interface HostTraceEvent {
  type: string
  parent_tool_use_id?: string | null
  message?: { content?: TraceBlock[] }
  result?: string
  is_error?: boolean
}

function responseIn(text: string) {
  // Completed tool results may wrap JSON in fences or host metadata.
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    for (let end = text.indexOf("}", start); end >= 0; end = text.indexOf("}", end + 1)) {
      try {
        const parsed = companionResponseSchema.safeParse(JSON.parse(text.slice(start, end + 1)))
        if (parsed.success) return parsed.data
      } catch { /* not a complete JSON object yet */ }
    }
  }
}

export function verifyCompanionTrace(events: HostTraceEvent[]) {
  const blocks = events.flatMap(event => event.message?.content ?? [])
  const calls = blocks.filter(block => block.type === "tool_use")
  assert.equal(calls.length, 1, "Expected one Agent call and no child tool calls")
  const call = calls[0]
  assert.equal(call.name, "Agent")
  assert.equal(call.input?.subagent_type, "companion")
  assert.ok(call.id, "Missing host invocation ID")
  const results = blocks.filter(block => block.type === "tool_result" && block.tool_use_id === call.id)
  assert.equal(results.length, 1, "Missing matching agent tool result")
  assert.notEqual(results[0].is_error, true)

  // Asynchronous Agent replies arrive as assistant events correlated to the original tool call.
  const childTexts = events.filter(event => event.type === "assistant" && event.parent_tool_use_id === call.id)
    .flatMap(event => event.message?.content ?? []).filter(block => block.type === "text").map(block => block.text ?? "")
  const content = results[0].content
  const synchronousText = typeof content === "string" ? content
    : (content ?? []).filter(block => block.type === "text").map(block => block.text ?? "").join("\n")
  const childResponse = childTexts.length
    ? childTexts.map(responseIn).filter(response => response !== undefined).at(-1)
    : responseIn(synchronousText)
  assert.ok(childResponse, "No completed response from the matching child; launch acknowledgement is insufficient")

  const final = events.filter(event => event.type === "result" && !event.parent_tool_use_id).at(-1)
  assert.equal(final?.is_error, false, "Host did not finish successfully")
  assert.ok(final.result, "Host returned no final response")
  const response = JSON.parse(final.result)
  assert.deepEqual(response, childResponse, "Parent output did not match the actual child result")
  return { response: childResponse, invocationId: call.id }
}
