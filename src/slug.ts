/**
 * Shared name -> file-name slug for the per-name JSON stores (characterStore.ts, campaignStore.ts).
 * Accents are stripped to their base letter ("Zoë" -> "zoe") rather than dropped ("zo"), so
 * accented names don't lose letters. Throws if nothing usable is left, so a name can never
 * collapse to an empty file name.
 */
export function slugifyName(name: string, kind: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, "")

  if (!slug) {
    throw new Error(`${kind} name "${name}" doesn't produce a usable slug`)
  }

  return slug
}
