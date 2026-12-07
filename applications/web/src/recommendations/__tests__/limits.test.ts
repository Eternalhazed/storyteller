import { describe, expect, it } from "vitest"

import { NO_LIMITS, limitLabels } from "@/recommendations/limits"

describe("limitLabels", () => {
  it("lifts a ruled-out subject with a sentence that reads right in the singular", () => {
    expect(limitLabels({ ...NO_LIMITS, excludeSubjects: ["mystery"] })).toEqual(
      [{ label: "No mystery", remove: "You can include mystery again." }],
    )
  })
})
