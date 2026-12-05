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
  currentIndex = -1,
) {
  const compact = rows.length > MAX_SEGMENTS
  const runs: { tone: Tone; count: number; current?: true }[] = []
  for (const [index, { rank, released }] of rows.entries()) {
    const tone =
      rank === undefined
        ? released
          ? "missing"
          : "announced"
        : COPY_TONES[rank]
    if (index === currentIndex) {
      runs.push({ tone, count: 1, current: true })
      continue
    }
    const last = runs.at(-1)
    if (compact && last?.tone === tone && !last.current) last.count++
    else runs.push({ tone, count: 1 })
  }
  return { compact, runs }
}
