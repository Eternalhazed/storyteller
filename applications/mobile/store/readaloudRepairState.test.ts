import { expect, test } from "vitest"

import {
  claimAutomaticReadaloudRepair,
  type ReadaloudRepairRecord,
} from "./readaloudRepairState"

const empty = {
  automaticAttempts: [],
  feedback: null,
} satisfies ReadaloudRepairRecord

test("an automatic attempt is blocked on the same fingerprint after hydration", () => {
  const claimed = claimAutomaticReadaloudRepair(empty, "before")
  expect(claimed).not.toBeNull()
  const persisted = JSON.parse(JSON.stringify(claimed)) as ReadaloudRepairRecord
  expect(claimAutomaticReadaloudRepair(persisted, "before")).toBeNull()
  const after = claimAutomaticReadaloudRepair(persisted, "after")
  expect(after?.automaticAttempts).toEqual(["before", "after"])
  expect(claimAutomaticReadaloudRepair(after!, "before")).toBeNull()
})

test("a missing fingerprint has its own one-time allowance per book", () => {
  const claimed = claimAutomaticReadaloudRepair(empty, null)!
  expect(claimAutomaticReadaloudRepair(claimed, null)).toBeNull()
  expect(
    claimAutomaticReadaloudRepair(claimed, "first fingerprint"),
  ).not.toBeNull()
  expect(claimAutomaticReadaloudRepair(empty, null)).not.toBeNull()
})
