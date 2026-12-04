import {
  type CatalogSeriesRow,
  type SeriesProgressBook,
} from "./seriesProgress"

const MAX_SEGMENTS = 40
const COPY_TONES = ["owned", "reading", "read"] as const

type Tone = (typeof COPY_TONES)[number] | "missing" | "announced"

export function getSeriesProgressBar(
  rows: readonly Pick<
    CatalogSeriesRow<SeriesProgressBook>,
    "released" | "rank"
  >[],
) {
  const compact = rows.length > MAX_SEGMENTS
  const runs: { tone: Tone; count: number }[] = []
  for (const { rank, released } of rows) {
    const tone =
      rank === undefined
        ? released
          ? "missing"
          : "announced"
        : COPY_TONES[rank]
    const last = runs.at(-1)
    if (compact && last?.tone === tone) last.count++
    else runs.push({ tone, count: 1 })
  }
  return { compact, runs }
}
