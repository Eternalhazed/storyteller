import {
  getEnvironmentData,
  locks,
  setEnvironmentData,
} from "node:worker_threads"

import z from "zod"

import { getSetting } from "@/database/settings"

export const DECIDER_MODELS = [
  "perplexity/pplx-decider-flash-v1.3:free",
  "perplexity/pplx-decider-flash-v1.3",
] as const
export type DeciderQuestion =
  | {
      type: "noul"
      instructions: string
      criteria?: { true: string; false: string }
    }
  | {
      type: "choice"
      instructions: string
      criteria: Record<string, string | null>
    }
  | { type: "score"; instructions: string; criteria: string[] }

const probability = z.number().min(0).max(1)
const confidence = probability.optional()
const probabilities = z.record(z.string(), probability).optional()
const answer = z.discriminatedUnion("type", [
  z.object({ type: z.literal("noul"), noul: probability, confidence }),
  z.object({
    type: z.literal("choice"),
    choice: z.string(),
    probabilities,
    confidence,
  }),
  z.object({
    type: z.literal("score"),
    score: z.number(),
    probabilities,
    confidence,
  }),
])
const resultSchema = z.object({ answers: z.record(z.string(), answer) })
export type DeciderAnswer = z.infer<typeof answer>

export async function getDeciderKey() {
  return (await getSetting("openRouterApiKey"))?.trim() || null
}

const INTERVAL = 60_000 / 15
const MAX_ATTEMPTS = 4
// Next and its Piscina workers share one rate limit, including retries. Child
// threads inherit the timestamp buffer, accessed only under the process lock.
const LOCK = "storyteller:decisions"
const inherited = getEnvironmentData(LOCK)
const clock =
  inherited instanceof SharedArrayBuffer ? inherited : new SharedArrayBuffer(8)
if (clock !== inherited) setEnvironmentData(LOCK, clock)
const nextStart = new DataView(clock)

export async function decide(
  apiKey: string,
  state: unknown,
  questions: Record<string, DeciderQuestion>,
  signal?: AbortSignal,
): Promise<{ model: string; answers: Record<string, DeciderAnswer> } | null> {
  if (!apiKey || signal?.aborted) return null
  for (const model of DECIDER_MODELS) {
    const body = JSON.stringify({ model, state, questions })
    for (let attempt = 1; ; attempt++) {
      const result = await locks
        .request(LOCK, signal ? { signal } : {}, async () => {
          const delay = nextStart.getFloat64(0) - Date.now()
          if (delay > 0) {
            const { promise, resolve } = Promise.withResolvers<undefined>()
            const timer = setTimeout(resolve, delay, undefined)
            const abort = () => {
              clearTimeout(timer)
              resolve(undefined)
            }
            signal?.addEventListener("abort", abort, { once: true })
            await promise
            signal?.removeEventListener("abort", abort)
          }
          signal?.throwIfAborted()
          const timeout = AbortSignal.timeout(45_000)
          nextStart.setFloat64(0, Date.now() + INTERVAL)
          const response = await fetch(
            "https://openrouter.ai/api/v1/decisions",
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
              },
              body,
              signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
              redirect: "error",
            },
          )
          if (!response.ok) {
            await response.body?.cancel()
            if (
              (response.status === 429 || response.status >= 500) &&
              attempt < MAX_ATTEMPTS
            )
              nextStart.setFloat64(
                0,
                Date.now() + INTERVAL * 2 ** (attempt - 1),
              )
            return response.status
          }
          const { answers } = resultSchema.parse(await response.json())
          for (const [name, question] of Object.entries(questions)) {
            const value = answers[name]
            if (value?.type !== question.type) return null
            if (
              value.type === "choice" &&
              question.type === "choice" &&
              !Object.hasOwn(question.criteria, value.choice)
            )
              return null
            if (
              value.type === "score" &&
              question.type === "score" &&
              (value.score < 0 || value.score > question.criteria.length - 1)
            )
              return null
          }
          return { model, answers }
        })
        .catch(() => null)
      if (typeof result !== "number") return result
      const transient = result === 429 || result >= 500
      if (transient && attempt < MAX_ATTEMPTS) continue
      if (transient || [402, 403, 404].includes(result)) break
      return null
    }
  }
  return null
}
