import { describe, expect, it } from "vitest"
import { z } from "zod"

import { StructuredCallError } from "./structured.ts"
import { type ModelClient, modelTool, runToolLoop } from "./tools.ts"

type Request = {
  tool_choice: { type: string; name?: string }
  system: { cache_control?: unknown }[]
  messages: {
    role: string
    content: {
      type: string
      cache_control?: unknown
      is_error?: boolean
      content?: string
    }[]
  }[]
}

/** A model that makes the given tool calls, one list per step. */
function scripted(steps: { name: string; input: unknown }[][]) {
  const requests: Request[] = []
  const client = {
    messages: {
      create: (request: Request) => {
        requests.push(structuredClone(request))
        const calls = steps[requests.length - 1] ?? steps.at(-1) ?? []
        return Promise.resolve({
          content: calls.map((call, index) => ({
            type: "tool_use",
            id: `call-${requests.length}-${index}`,
            ...call,
          })),
          stop_reason: "tool_use",
          usage: { input_tokens: 100, output_tokens: 10 },
        })
      },
    },
  } as unknown as ModelClient
  return { client, requests }
}

const finish = {
  name: "answer",
  description: "Answer.",
  schema: z.object({ text: z.string().min(1) }),
}

function echo(seen: string[]) {
  return modelTool({
    name: "echo",
    description: "Echo a word.",
    schema: z.object({ word: z.string() }),
    run: ({ word }) => {
      seen.push(word)
      return `said ${word}`
    },
  })
}

const base = {
  apiKey: "key",
  model: "claude-sonnet-5-5",
  system: "Be brief.",
  user: "Hi",
}

describe("runToolLoop", () => {
  it("runs tools, sends invalid input back to the model, and returns the checked answer", async () => {
    const seen: string[] = []
    const { client, requests } = scripted([
      [
        { name: "echo", input: { word: "one" } },
        { name: "echo", input: {} },
      ],
      [{ name: "answer", input: { text: "" } }],
      [{ name: "answer", input: { text: "done" } }],
    ])
    const result = await runToolLoop({
      ...base,
      tools: [echo(seen)],
      finish,
      client,
    })
    expect(result.answer).toEqual({ text: "done" })
    expect(result.steps).toBe(3)
    expect(result.usage).toMatchObject({ inputTokens: 300, outputTokens: 30 })
    expect(seen).toEqual(["one"])
    const results = requests[1]!.messages.at(-1)!.content
    expect(results.map((each) => [each.content, !!each.is_error])).toEqual([
      ["said one", false],
      [
        "Invalid input: word: Invalid input: expected string, received undefined",
        true,
      ],
    ])
    expect(requests[2]!.messages.at(-1)!.content[0]).toMatchObject({
      is_error: true,
    })
  })

  it("caches the prompt and the newest turn, and forces the answer on the last step", async () => {
    const { client, requests } = scripted([
      [{ name: "echo", input: { word: "one" } }],
      [{ name: "answer", input: { text: "done" } }],
    ])
    await runToolLoop({
      ...base,
      tools: [echo([])],
      finish,
      client,
      maxSteps: 2,
    })
    expect(requests.map((each) => each.tool_choice)).toEqual([
      { type: "any" },
      { type: "tool", name: "answer" },
    ])
    for (const request of requests) {
      expect(request.system[0]?.cache_control).toEqual({ type: "ephemeral" })
      const marked = request.messages.flatMap((message) =>
        message.content.filter((block) => block.cache_control),
      )
      expect(marked).toEqual([request.messages.at(-1)!.content.at(-1)])
    }
  })

  it("reports what a loop that never answers spent", async () => {
    const { client } = scripted([[{ name: "echo", input: { word: "again" } }]])
    const failure = runToolLoop({
      ...base,
      tools: [echo([])],
      finish,
      client,
      maxSteps: 2,
    })
    await expect(failure).rejects.toBeInstanceOf(StructuredCallError)
    await expect(failure).rejects.toMatchObject({
      usage: { inputTokens: 200, outputTokens: 20 },
    })
  })
})
