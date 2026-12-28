/** How long rows above the anchor may still change size once a grid is drawn. */
const SETTLE_MS = 2_000
/** A list reports what is in view up to this long after it scrolled. */
const REPORT_MS = 1_000

/**
 * The item a reader is at in a grid, kept while the grid is rebuilt for
 * another column count. Turning the screen also moves rows, before and after
 * the rebuild; only scrolling is the reader moving, so turning it back
 * returns to the same item.
 */
export function createGridAnchor(now: () => number = Date.now) {
  let key: string | null = null
  let settledAt = 0
  let scrolledAt = Number.NEGATIVE_INFINITY
  return {
    /** The items in view changed. */
    seen(first: string) {
      if (now() - scrolledAt < REPORT_MS) key = first
    },
    scrolled() {
      if (now() >= settledAt) scrolledAt = now()
    },
    /** The reader took over before the grid settled. */
    dragged() {
      settledAt = 0
    },
    reset() {
      key = null
      settledAt = 0
    },
    /**
     * The content changed size; whether the grid is still settling. A slow
     * device draws a rebuilt grid late, so the clock starts here.
     */
    resized(): boolean {
      if (settledAt === Number.POSITIVE_INFINITY) settledAt = now() + SETTLE_MS
      return now() < settledAt
    },
    /** The row that shows the reader's item once the grid has `columns`. */
    rebuild(keys: readonly string[], columns: number): number {
      settledAt = Number.POSITIVE_INFINITY
      scrolledAt = Number.NEGATIVE_INFINITY
      return Math.floor(
        Math.max(0, key === null ? 0 : keys.indexOf(key)) / columns,
      )
    },
  }
}
