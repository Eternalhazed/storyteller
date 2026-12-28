import { useCallback, useLayoutEffect, useRef, useState } from "react"
import { type FlatList } from "react-native"

import { createGridAnchor } from "@/store/gridPosition"

/**
 * Keeps the reader's place when a FlatList grid is rebuilt, which it must be
 * for another column count. `mode` rebuilds it for any other change of layout.
 */
export function useGridPosition<T>(
  items: readonly T[],
  columns: number,
  {
    keyOf,
    rowHeight,
    mode = "",
  }: {
    /** Must stay the same function between renders. */
    keyOf: (item: T) => string
    /** Best guess, for rows not measured yet. */
    rowHeight: number
    mode?: string
  },
) {
  const list = useRef<FlatList<T>>(null)
  const [anchor] = useState(() => createGridAnchor())
  const [layout, setLayout] = useState({ columns, mode, row: 0 })
  useLayoutEffect(() => {
    if (layout.columns === columns && layout.mode === mode) return
    const row = anchor.rebuild(items.map(keyOf), columns)
    setLayout({ columns, mode, row })
  }, [anchor, columns, items, keyOf, layout, mode])

  const onViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: { item: T }[] }) => {
      if (viewableItems[0]) anchor.seen(keyOf(viewableItems[0].item))
    },
    [anchor, keyOf],
  )
  const reset = useCallback(() => {
    anchor.reset()
    list.current?.scrollToOffset({ offset: 0, animated: false })
  }, [anchor])
  const row = layout.row * layout.columns < items.length ? layout.row : 0

  return {
    key: `${layout.mode}:${layout.columns}`,
    reset,
    props: {
      ref: list,
      numColumns: layout.columns,
      initialScrollIndex: row,
      onViewableItemsChanged,
      onScroll: anchor.scrolled,
      onScrollBeginDrag: anchor.dragged,
      // The first scroll only estimates the rows above. Measuring them resizes
      // the content, so go to the row again once their sizes are in.
      onContentSizeChange: () => {
        if (!anchor.resized() || row === 0) return
        requestAnimationFrame(() => {
          list.current?.scrollToIndex({ index: row, animated: false })
        })
      },
      onScrollToIndexFailed: ({
        index,
        averageItemLength,
      }: {
        index: number
        averageItemLength: number
      }) => {
        list.current?.scrollToOffset({
          offset: index * (averageItemLength || rowHeight),
          animated: false,
        })
      },
    },
  }
}
