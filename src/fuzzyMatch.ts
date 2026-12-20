/**
 * Pure fuzzy name matching shared by srd.ts/srd2024.ts (matching cache-file slugs) and lore.ts
 * (matching display names) as a fallback when an exact lookup misses. No MCP/transport imports.
 */

/** Edit distance counting insertions, deletions, substitutions and adjacent swaps (optimal string alignment). */
function levenshtein(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  const dp: number[][] = Array.from({ length: rows }, () => new Array(cols).fill(0))
  for (let i = 0; i < rows; i++) dp[i][0] = i
  for (let j = 0; j < cols; j++) dp[0][j] = j
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1])
      // Swapping two neighbouring letters ("Thron" for "Thorn") is one typo, not two.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1)
      }
    }
  }
  return dp[rows - 1][cols - 1]
}

/**
 * Finds the closest match to `query` among `candidates` (case-insensitive), for tolerating typos
 * and partial names in an otherwise exact lookup. Prefers a substring match -- e.g. "goblin" is
 * meant to reach "Goblin Boss" -- over edit distance, but only resolves when exactly one
 * candidate is the best fit; an ambiguous tie (equally good substring or edit-distance matches)
 * returns undefined so the caller falls back to its plain "not found" error rather than silently
 * guessing wrong.
 */
export function fuzzyMatch(query: string, candidates: string[]): string | undefined {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery || candidates.length === 0) return undefined

  const containing = candidates.filter(c => c.toLowerCase().includes(normalizedQuery))
  if (containing.length > 0) {
    containing.sort((a, b) => a.length - b.length)
    return containing.length === 1 || containing[0].length < containing[1].length
      ? containing[0]
      : undefined
  }

  const maxDistance = Math.max(1, Math.floor(normalizedQuery.length * 0.3))
  let best: string | undefined
  let bestDistance = Infinity
  let tied = false
  for (const candidate of candidates) {
    const distance = levenshtein(normalizedQuery, candidate.toLowerCase())
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
      tied = false
    } else if (distance === bestDistance) {
      tied = true
    }
  }
  return best !== undefined && bestDistance <= maxDistance && !tied ? best : undefined
}
