import Anthropic from "@anthropic-ai/sdk"
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import type { z } from "zod"

import {
  StructuredCallError,
  type TokenUsage,
  addUsage,
  emptyUsage,
} from "./structured.ts"

/** Where model calls go; tests pass a scripted stand-in. */
export type ModelClient = Pick<Anthropic, "messages">

export interface ModelTool<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  schema: S
  /**
   * False keeps this tool out of the strict grammar the API compiles for
   * every strict tool together, which has a size limit. Its input is still
   * validated on arrival, so a bad call goes back to the model to correct.
   */
  strict?: boolean
  /** Returns the text the model reads as the tool's result. */
  run(input: z.output<S>): Promise<string> | string
}

/** A tool with its input type erased, for lists of mixed tools. */
export type AnyModelTool = ModelTool

export function modelTool<S extends z.ZodType>(tool: ModelTool<S>) {
  return tool as unknown as AnyModelTool
}

export interface ToolLoopOptions<F extends z.ZodType> {
  apiKey: string
  model: string
  system: string
  /** The opening user message. */
  user: string
  tools: AnyModelTool[]
  /** The tool whose call ends the loop; its validated input is the answer. */
  finish: Omit<ModelTool<F>, "run">
  /** Model calls at most; the last one gives the answer. */
  maxSteps?: number
  maxTokens?: number
  client?: ModelClient
}

const CACHE = { type: "ephemeral" } as const

/**
 * Strict tools: the model's input always fits the schema's shape. Limits the
 * schema cannot express (lengths, counts) are still checked on arrival.
 */
function toolParam(tool: Omit<AnyModelTool, "run">): Anthropic.Tool {
  return {
    name: tool.name,
    description: tool.description,
    input_schema: zodOutputFormat(tool.schema)
      .schema as Anthropic.Tool.InputSchema,
    strict: tool.strict ?? true,
  }
}

function problemText(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`)
    .join("; ")
}

/**
 * Let a Claude model call tools until it calls `finish`. Inputs are
 * validated, and an invalid one goes back to the model as an error to
 * correct. Newer models cannot be forced to call a tool, so when the model
 * replies in prose instead, or the last step comes, it is asked for the
 * answer as structured output in `finish`'s shape. The system prompt and
 * tools are cached, and so is the conversation so far at each step.
 */
export async function runToolLoop<F extends z.ZodType>(
  options: ToolLoopOptions<F>,
): Promise<{ answer: z.output<F>; usage: TokenUsage; steps: number }> {
  const client =
    options.client ?? new Anthropic({ apiKey: options.apiKey, maxRetries: 3 })
  const maxSteps = options.maxSteps ?? 6
  const tools = new Map(options.tools.map((tool) => [tool.name, tool]))
  const params = [...options.tools, options.finish].map(toolParam)
  const usage = emptyUsage()
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: [{ type: "text", text: options.user }] },
  ]
  let wrapUp = false

  for (let step = 1; step <= maxSteps; step++) {
    const last = wrapUp || step === maxSteps
    const response = await client.messages.create({
      model: options.model,
      // Thinking counts against this too.
      max_tokens: options.maxTokens ?? 8000,
      system: [{ type: "text", text: options.system, cache_control: CACHE }],
      tools: params,
      tool_choice: last ? { type: "none" } : { type: "auto" },
      ...(last && {
        output_config: { format: zodOutputFormat(options.finish.schema) },
      }),
      messages: withCacheMark(messages),
    })
    addUsage(usage, {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
    })
    if (last) {
      return {
        answer: structuredAnswer(options.finish.schema, response, usage),
        usage,
        steps: step,
      }
    }

    const calls = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
    )
    if (!calls.length) {
      messages.push(
        { role: "assistant", content: response.content },
        { role: "user", content: [{ type: "text", text: ANSWER_NOW }] },
      )
      wrapUp = true
      continue
    }

    const results: Anthropic.ToolResultBlockParam[] = []
    for (const call of calls) {
      if (call.name !== options.finish.name) continue
      const parsed = options.finish.schema.safeParse(call.input)
      if (parsed.success) return { answer: parsed.data, usage, steps: step }
      results.push({
        type: "tool_result",
        tool_use_id: call.id,
        is_error: true,
        content: `Invalid answer: ${problemText(parsed.error)}`,
      })
    }
    results.push(
      ...(await Promise.all(
        calls
          .filter((call) => call.name !== options.finish.name)
          .map((call) => runCall(tools.get(call.name), call)),
      )),
    )
    messages.push(
      { role: "assistant", content: response.content },
      { role: "user", content: results },
    )
  }
  throw new StructuredCallError("the model never gave an answer", usage)
}

const ANSWER_NOW = "Give your answer now."

/** The answer a step without tools returned as JSON text. */
function structuredAnswer<F extends z.ZodType>(
  schema: F,
  response: Anthropic.Message,
  usage: TokenUsage,
): z.output<F> {
  const text = response.content.find((block) => block.type === "text")
  if (response.stop_reason !== "end_turn" || !text) {
    throw new StructuredCallError(
      `the model stopped early (${response.stop_reason ?? "unknown"})`,
      usage,
    )
  }
  let json: unknown
  try {
    json = JSON.parse(text.text)
  } catch {
    throw new StructuredCallError("the answer was not JSON", usage)
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) {
    throw new StructuredCallError(
      `the answer did not fit: ${problemText(parsed.error)}`,
      usage,
    )
  }
  return parsed.data
}

async function runCall(
  tool: AnyModelTool | undefined,
  call: Anthropic.ToolUseBlock,
): Promise<Anthropic.ToolResultBlockParam> {
  const result = (content: string, isError = false) => ({
    type: "tool_result" as const,
    tool_use_id: call.id,
    content,
    ...(isError && { is_error: true }),
  })
  if (!tool) return result(`Unknown tool ${call.name}`, true)
  const parsed = tool.schema.safeParse(call.input)
  if (!parsed.success) {
    return result(`Invalid input: ${problemText(parsed.error)}`, true)
  }
  try {
    return result(await tool.run(parsed.data))
  } catch (error) {
    return result(
      `The tool failed: ${error instanceof Error ? error.message : String(error)}`,
      true,
    )
  }
}

/** The messages with a cache mark on the newest block (a user turn) only. */
function withCacheMark(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const last = messages.at(-1)
  if (last?.role !== "user" || typeof last.content === "string") {
    return messages
  }
  const content = [...last.content]
  const block = content.at(-1)
  if (block?.type === "text" || block?.type === "tool_result") {
    content[content.length - 1] = { ...block, cache_control: CACHE }
  }
  return [...messages.slice(0, -1), { role: "user", content }]
}
