import { describe, expect, it } from "vitest"
import { z } from "zod"

import { StructuredCallError } from "./structured.ts"
import { type ModelClient, modelTool, runToolLoop } from "./tools.ts"

type Request = {
  tool_choice: { type: string }
  tools: { name: string; strict?: boolean }[]
  output_config?: { format?: { type: string } }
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

/**
 * A model that answers each step in turn: a list of tool calls, or text
 * (prose, or JSON when asked for structured output).
 */
function scripted(steps: ({ name: string; input: unknown }[] | string)[]) {
  const requests: Request[] = []
  const client = {
    messages: {
      create: (request: Request) => {
        // As sent: JSON, so the format's parse function drops away.
        requests.push(JSON.parse(JSON.stringify(request)) as Request)
        const step = steps[requests.length - 1] ?? steps.at(-1) ?? []
        return Promise.resolve({
          content:
            typeof step === "string"
              ? [{ type: "text", text: step }]
              : step.map((call, index) => ({
                  type: "tool_use",
                  id: `call-${requests.length}-${index}`,
                  ...call,
                })),
          stop_reason: typeof step === "string" ? "end_turn" : "tool_use",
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

  it("caches the prompt and the newest turn, and asks for a structured answer on the last step", async () => {
    const { client, requests } = scripted([
      [{ name: "echo", input: { word: "one" } }],
      '{"text":"done"}',
    ])
    const result = await runToolLoop({
      ...base,
      tools: [echo([])],
      finish,
      client,
      maxSteps: 2,
    })
    expect(result.answer).toEqual({ text: "done" })
    expect(requests.map((each) => each.tool_choice)).toEqual([
      { type: "auto" },
      { type: "none" },
    ])
    expect(requests[0]!.output_config).toBeUndefined()
    expect(requests[1]!.output_config?.format?.type).toBe("json_schema")
    expect(requests[0]!.tools.map((tool) => [tool.name, tool.strict])).toEqual([
      ["echo", true],
      ["answer", true],
    ])
    for (const request of requests) {
      expect(request.system[0]?.cache_control).toEqual({ type: "ephemeral" })
      const marked = request.messages.flatMap((message) =>
        message.content.filter((block) => block.cache_control),
      )
      expect(marked).toEqual([request.messages.at(-1)!.content.at(-1)])
    }
  })

  it("asks for the answer in shape when the model replies in prose", async () => {
    const { client, requests } = scripted([
      "Here is what I found: done.",
      '{"text":"done"}',
    ])
    const result = await runToolLoop({
      ...base,
      tools: [echo([])],
      finish,
      client,
    })
    expect(result).toMatchObject({ answer: { text: "done" }, steps: 2 })
    expect(requests[1]!.tool_choice).toEqual({ type: "none" })
    expect(requests[1]!.messages.at(-1)!.content[0]).toMatchObject({
      type: "text",
      text: "Give your answer now.",
    })
  })

  it("reports what a loop that never answers spent", async () => {
    const { client } = scripted([
      [{ name: "echo", input: { word: "again" } }],
      "I could not decide.",
    ])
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
