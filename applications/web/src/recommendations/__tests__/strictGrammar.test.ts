import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { type ModelClient } from "@storyteller/xray"

import { type TestDbContext, setupTestDb } from "@/__tests__/harness/testDb"
import { setCatalogForTests } from "@/catalog"
import { answerHelper } from "@/recommendations/helper"
import { setModelClientForTests } from "@/recommendations/model"

import { FakeCatalog, seedReader } from "./fixtures"

const AI = {
  apiKey: "test",
  model: "claude-sonnet-5-5",
  fastModel: "claude-haiku-5-5",
  monthlyBudgetUsd: 5,
  webSearchKey: "on",
  redditKey: "on",
}

vi.mock("@/recommendations/ai", () => ({
  getAiConfig: () => Promise.resolve(AI),
}))

/**
 * The API compiles every strict tool's schema into one grammar and refuses
 * the request when the schemas hold more than 16 union-typed parameters
 * (each nullable field is one). Crossing it took the whole helper down.
 */
const MAX_STRICT_UNIONS = 16

let ctx: TestDbContext

beforeEach(() => {
  ctx = setupTestDb()
  setCatalogForTests(new FakeCatalog())
})

afterEach(() => {
  setModelClientForTests(undefined)
  setCatalogForTests(null)
  ctx[Symbol.dispose]()
})

it("keeps the helper's strict tools within the API's union limit, with every tool offered", async () => {
  const reader = seedReader(ctx, "reader-a")
  let tools: { name: string; strict?: boolean; input_schema: unknown }[] = []
  setModelClientForTests({
    messages: {
      create: (params: { tools: typeof tools }) => {
        tools = params.tools
        return Promise.reject(new Error("stop after the first request"))
      },
    },
  } as unknown as ModelClient)

  await answerHelper(reader, AI, [
    { role: "reader", text: "Napoleonic naval series like Hornblower" },
  ]).catch(() => null)

  expect(tools.map((tool) => tool.name)).toEqual(
    expect.arrayContaining(["web_search", "reddit_threads", "answer"]),
  )
  const unions = tools
    .filter((tool) => tool.strict !== false)
    .reduce(
      (sum, tool) =>
        sum +
        (JSON.stringify(tool.input_schema).match(/"anyOf"/g)?.length ?? 0),
      0,
    )
  expect(unions).toBeLessThanOrEqual(MAX_STRICT_UNIONS)
})
