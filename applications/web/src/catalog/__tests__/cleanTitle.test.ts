import { describe, expect, it } from "vitest"

import { cleanTitle } from "@/catalog/audible"

describe("cleanTitle", () => {
  it("drops a series prefix with a trailing book number", () => {
    expect(
      cleanTitle("EMPEROR: The Gates of Rome, Book 1 (Unabridged)", [
        "Emperor",
      ]),
    ).toBe("The Gates of Rome")
    expect(
      cleanTitle("His Dark Materials: The Subtle Knife (Book 2)", [
        "His Dark Materials",
      ]),
    ).toBe("The Subtle Knife")
  })

  it("keeps a prefix that is not one of the product's series", () => {
    expect(
      cleanTitle("Sharpe's Eagle: The Talavera Campaign (Book 8)", [
        "The Sharpe Series",
      ]),
    ).toBe("Sharpe's Eagle: The Talavera Campaign")
    expect(cleanTitle("Dune: Book One (Book 1)", [])).toBe(
      "Dune: Book One (Book 1)",
    )
  })
})
