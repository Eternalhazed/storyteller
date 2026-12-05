import { type BookRating } from "@storyteller/web/src/catalog/ratingTypes"

import { Text } from "./ui/text"

function ratingFormats(locale?: string) {
  return {
    average: new Intl.NumberFormat(locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }),
    count: new Intl.NumberFormat(locale),
    compact: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }),
  }
}

const defaultFormats = ratingFormats()

// Hermes on iOS accepts Intl's compact notation but prints an unscaled number.
// Scale the count ourselves while letting Intl format the localized digits.
const countUnits = [
  [1_000_000_000, "B"],
  [1_000_000, "M"],
  [1_000, "k"],
] as const

function formatCompactCount(count: number, format: Intl.NumberFormat) {
  for (const [divisor, suffix] of countUnits) {
    if (count >= divisor) {
      const scaled = count / divisor
      return `${format.format(scaled >= 10 ? Math.round(scaled) : scaled)}${suffix}`
    }
  }
  return format.format(count)
}

export function formatAudibleRating(
  rating: BookRating,
  compact = false,
  locale?: string,
) {
  const formats = locale ? ratingFormats(locale) : defaultFormats
  const average = formats.average.format(rating.average)
  const count = formats.count.format(rating.count)
  const reviews = `${formats.count.format(rating.reviews)} ${rating.reviews === 1 ? "review" : "reviews"}`
  return {
    text: compact
      ? `★ ${average} (${formatCompactCount(rating.count, formats.compact)})`
      : `★ ${average} · ${count} ratings · ${reviews}`,
    accessibilityLabel: `Rated ${average} out of 5 by ${count} Audible listeners, ${reviews}`,
  }
}

export function AudibleRating({
  rating,
  compact = false,
}: {
  rating?: BookRating | null | undefined
  compact?: boolean
}) {
  if (!rating) return null
  const { text, accessibilityLabel } = formatAudibleRating(rating, compact)

  return (
    <Text
      accessibilityLabel={accessibilityLabel}
      className={compact ? "text-muted-foreground text-xs" : "text-sm"}
      numberOfLines={compact ? 1 : undefined}
    >
      {text}
      {!compact && (
        <>
          {"\n"}
          <Text className="text-muted-foreground text-xs">
            Audible listeners
          </Text>
        </>
      )}
    </Text>
  )
}
