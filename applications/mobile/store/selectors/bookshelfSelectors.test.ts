import { expect, test, vi } from "vitest"

import { formatTimeHuman } from "./bookshelfSelectors"

vi.mock("@/store/localApi", () => ({ localApi: {} }))

test("a short listening session does not read as zero minutes remaining", () => {
  expect(formatTimeHuman(120, 2)).toBe("1 min")
  expect(formatTimeHuman(97.5, 2)).toBe("48 sec")
  expect(formatTimeHuman(1)).toBe("1 sec")
  expect(formatTimeHuman(0)).toBe("0 sec")
})
