import { describe, expect, test } from "vitest"

import { createGridAnchor } from "./gridPosition"

const books = Array.from({ length: 98 }, (_, index) => `book-${index}`)

function grid() {
  let time = 0
  const anchor = createGridAnchor(() => time)
  return {
    anchor,
    wait(ms: number) {
      time += ms
    },
    scrollTo(first: string) {
      anchor.scrolled()
      time += 250
      anchor.seen(first)
    },
  }
}

describe("grid anchor", () => {
  test("turning the screen back and forth returns to the same book", () => {
    const { anchor, wait, scrollTo } = grid()
    scrollTo("book-22")
    wait(5_000)
    // the wider screen reflows the old rows before the columns change
    anchor.seen("book-12")
    expect(anchor.rebuild(books, 8)).toBe(2)
    // a slow device draws the grid late, then scrolls to the row by itself
    wait(4_000)
    scrollTo("book-0")
    expect(anchor.resized()).toBe(true)
    scrollTo("book-8")
    anchor.seen("book-16")
    wait(5_000)
    expect(anchor.resized()).toBe(false)
    anchor.seen("book-16")
    expect(anchor.rebuild(books, 5)).toBe(4)
    anchor.resized()
    scrollTo("book-20")
    wait(5_000)
    expect(anchor.rebuild(books, 8)).toBe(2)
  })

  test("follows the reader once the grid settled, or as soon as they drag", () => {
    const { anchor, wait, scrollTo } = grid()
    scrollTo("book-22")
    anchor.rebuild(books, 8)
    expect(anchor.resized()).toBe(true)
    anchor.dragged()
    expect(anchor.resized()).toBe(false)
    scrollTo("book-40")
    expect(anchor.rebuild(books, 5)).toBe(8)
    anchor.resized()
    wait(5_000)
    scrollTo("book-60")
    expect(anchor.rebuild(books, 8)).toBe(7)
  })

  test("starts at the top after a reset or when the book left the list", () => {
    const { anchor, scrollTo } = grid()
    scrollTo("book-22")
    expect(anchor.rebuild(["other"], 8)).toBe(0)
    anchor.reset()
    expect(anchor.rebuild(books, 8)).toBe(0)
  })
})
