/** The Claude Code named subagent companion dispatch targets. Shared by the play launcher and the host smoke test. */
import { companionInstructions } from "../src/companionDispatch.js"

export const COMPANION_AGENT = "companion"

// An empty tools list keeps the companion tool-free. Leaving tools out would inherit every tool.
export const companionAgents = {
  [COMPANION_AGENT]: {
    description: "Roleplay the supplied companion packet in isolated context",
    prompt: companionInstructions,
    tools: [] as string[],
  },
}
