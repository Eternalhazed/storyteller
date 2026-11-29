import { describe, expect, test, vi } from "vitest"

vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }))

const { KEEP_FOR_MS, restorable } = await import("./helperConversation")

const entries = [{ role: "reader" as const, text: "A standalone" }]

describe("resuming the reading helper", () => {
  test("picks a conversation back up within a day", () => {
    expect(restorable({ savedAt: 1_000, entries }, 1_000 + KEEP_FOR_MS)).toBe(
      entries,
    )
  })

  test("starts fresh after a day of quiet or with nothing said", () => {
    expect(
      restorable({ savedAt: 1_000, entries }, 1_001 + KEEP_FOR_MS),
    ).toBeNull()
    expect(restorable({ savedAt: 1_000, entries: [] }, 1_000)).toBeNull()
    expect(restorable(null, 1_000)).toBeNull()
  })
})
