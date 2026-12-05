import { StyleSheet, View } from "react-native"
import { useCSSVariable } from "uniwind"

import { cn } from "@/lib/utils"
import {
  type CatalogSeriesRow,
  type SeriesProgressBook,
} from "@/store/seriesProgress"
import { getSeriesProgressBar } from "@/store/seriesProgressBar"

const HEIGHT = 6

export function SeriesProgressBar({
  rows,
  progressLabel,
  currentPosition = null,
}: {
  rows: readonly CatalogSeriesRow<SeriesProgressBook>[]
  progressLabel?: string
  currentPosition?: number | null
}) {
  const foreground = useCSSVariable("--color-foreground") as string
  const primary = useCSSVariable("--color-primary") as string
  const border = useCSSVariable("--color-border") as string
  if (!rows.length) return null
  const currentIndex =
    currentPosition === null
      ? -1
      : rows.findIndex(({ entry }) => entry.position === currentPosition)
  const { compact, runs } = getSeriesProgressBar(rows, currentIndex)
  return (
    <View
      accessible={progressLabel !== undefined}
      accessibilityLabel={progressLabel}
      accessibilityElementsHidden={progressLabel === undefined}
      importantForAccessibility={progressLabel ? "yes" : "no-hide-descendants"}
      className={cn("flex-row items-center", !compact && "gap-0.5")}
      style={{ height: HEIGHT }}
    >
      {runs.map(({ tone, count, current }, index) => (
        <View
          key={index}
          style={{
            flex: count,
            height: current || tone !== "missing" ? HEIGHT : 2,
            borderRadius: compact && !current ? 0 : 2,
            borderColor: current
              ? primary
              : tone === "announced"
                ? border
                : undefined,
            borderWidth: current
              ? 1
              : tone === "announced"
                ? StyleSheet.hairlineWidth
                : 0,
            padding: current ? 1 : 0,
            borderStyle: tone === "announced" ? "dashed" : "solid",
          }}
        >
          {tone !== "announced" && (
            <View
              style={{
                flex: 1,
                borderRadius: compact && !current ? 0 : 1,
                backgroundColor:
                  tone === "owned"
                    ? foreground
                    : tone === "missing"
                      ? border
                      : primary,
                opacity: tone === "owned" ? 0.45 : tone === "reading" ? 0.5 : 1,
              }}
            />
          )}
        </View>
      ))}
    </View>
  )
}
