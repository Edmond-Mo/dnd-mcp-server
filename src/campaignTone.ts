/**
 * Closed vocabulary shared by LoreBBEG.tone (lore.ts) and CampaignSeed.tone (campaignSeed.ts) --
 * lives in its own leaf module (rather than being defined in either of those two files) so both
 * can import it without one depending on the other. Kept small and shared so start_campaign can
 * compare a seed's tone to a bbegOverride's tone directly by string equality, without any
 * fuzzy/semantic matching.
 */
export const CAMPAIGN_TONES = [
  "gothic-horror",
  "war-epic",
  "whimsical",
  "mystery",
  "high-fantasy-adventure",
  "grimdark",
  "political-intrigue",
  "cosmic-horror",
] as const

export type CampaignTone = (typeof CAMPAIGN_TONES)[number]
