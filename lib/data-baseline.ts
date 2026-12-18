/** Allow a reviewed ingest to grow the roster without allowing a missing
 * official to be masked by a new name or a larger total elsewhere. */
export const BASELINE_KEYS = ["officialCount", "trumpTotal", "trump278T", "counted", "preserved", "rows278T"] as const;
export type DataBaseline = Record<(typeof BASELINE_KEYS)[number], number> & { officialSlugs: string[] };

export function checkDataBaseline(
  pinned: DataBaseline,
  current: DataBaseline,
  indexed: string[],
  sourceFiles: string[],
  rebaseline: boolean
): void {
  const valid = (slugs: string[], count: number) =>
    Array.isArray(slugs) && slugs.length === count && new Set(slugs).size === count &&
    slugs.every((slug) => typeof slug === "string" && slug.trim().length > 0);
  if (!valid(pinned.officialSlugs, pinned.officialCount)) throw new Error("Invalid pinned roster or official count");
  if (!valid(current.officialSlugs, current.officialCount)) throw new Error("Exported official count or unique slugs disagree");
  const exported = new Set(current.officialSlugs);
  for (const [label, slugs] of [["index", indexed], ["source files", sourceFiles]] as const) {
    if (!valid(slugs, current.officialCount) || slugs.some((slug) => !exported.has(slug))) {
      throw new Error(`Official ${label} disagree with the export`);
    }
  }
  for (const slug of pinned.officialSlugs) {
    if (!exported.has(slug)) throw new Error(`Missing previously tracked official: ${slug}`);
  }
  for (const key of BASELINE_KEYS) {
    const before = pinned[key], after = current[key];
    if (![before, after].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error(`Invalid total: ${key}`);
    if (after < before) throw new Error(`${key} would fall from ${before} to ${after}`);
    if (!rebaseline && after !== before) throw new Error(`${key}: expected ${before}, got ${after}`);
  }
}
