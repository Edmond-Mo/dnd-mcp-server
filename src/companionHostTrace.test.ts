import { test } from "node:test"
import assert from "node:assert/strict"
import { verifyCompanionTrace, type HostTraceEvent } from "../scripts/companionHostTrace.js"

const response = { version: 1, requestId: "1a42d9ad-e040-4934-9a6c-4a975e37af65", characterName: "Kael",
  dialogue: "I'll watch the door.", intent: "Watch the doorway", target: "door", rationale: "Protect my friend" }
const call: HostTraceEvent = { type: "assistant", message: { content: [{ type: "tool_use", id: "call-1", name: "Agent", input: { subagent_type: "companion" } }] } }
const launch: HostTraceEvent = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call-1", content: [{ type: "text", text: "Async agent launched successfully." }] }] } }
const child: HostTraceEvent = { type: "assistant", parent_tool_use_id: "call-1", message: { content: [{ type: "text", text: "```json\n" + JSON.stringify(response) + "\n```" }] } }
const final: HostTraceEvent = { type: "result", is_error: false, result: JSON.stringify(response) }

test("verifies a synchronous completed tool result", () => {
  const result: HostTraceEvent = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call-1", content: JSON.stringify(response) }] } }
  assert.deepEqual(verifyCompanionTrace([call, result, final]).response, response)
})

test("verifies an async child response by its parent tool call ID", () => {
  assert.equal(verifyCompanionTrace([call, launch, child, final]).invocationId, "call-1")
})

test("launch acknowledgements and unrelated child results cannot prove completion", () => {
  assert.throws(() => verifyCompanionTrace([call, launch, final]), /No completed response/)
  assert.throws(() => verifyCompanionTrace([call, launch, { ...child, parent_tool_use_id: "other-call" }, final]), /No completed response/)
})

test("rejects parent-authored substitutions and child tool calls", () => {
  assert.throws(() => verifyCompanionTrace([call, launch, child, { ...final, result: JSON.stringify({ ...response, dialogue: "Invented" }) }]), /did not match/)
  const forbidden: HostTraceEvent = { type: "assistant", parent_tool_use_id: "call-1", message: { content: [{ type: "tool_use", name: "roll_check", id: "child-call" }] } }
  assert.throws(() => verifyCompanionTrace([call, launch, forbidden, child, final]), /no child tool calls/)
})
