import { View } from "react-native"

import { cn } from "@/lib/utils"
import {
  type CatalogSeriesRow,
  type SeriesProgressBook,
} from "@/store/seriesProgress"
import { getSeriesProgressBar } from "@/store/seriesProgressBar"

const TONE = {
  read: "bg-primary",
  reading: "bg-primary/50",
  owned: "bg-foreground/20",
  missing: "bg-border",
  announced: "border-border border border-dashed",
}

export function SeriesProgressBar({
  rows,
  progressLabel,
}: {
  rows: readonly CatalogSeriesRow<SeriesProgressBook>[]
  progressLabel?: string
}) {
  if (!rows.length) return null
  const { compact, runs } = getSeriesProgressBar(rows)
  return (
    <View
      accessible={progressLabel !== undefined}
      accessibilityLabel={progressLabel}
      accessibilityElementsHidden={progressLabel === undefined}
      importantForAccessibility={progressLabel ? "yes" : "no-hide-descendants"}
      className={cn(
        "h-1.5 flex-row overflow-hidden rounded-sm",
        !compact && "gap-0.5",
      )}
    >
      {runs.map(({ tone, count }, index) => (
        <View
          key={index}
          className={cn(TONE[tone], !compact && "rounded-sm")}
          style={{ flex: count }}
        />
      ))}
    </View>
  )
}
