import { type ModelClient } from "@storyteller/xray"

declare global {
  // eslint-disable-next-line no-var
  var recommendationModelClient: ModelClient | undefined
}

/** Swapped in by tests; otherwise the Anthropic API is called. */
export function setModelClientForTests(client: ModelClient | undefined) {
  globalThis.recommendationModelClient = client
}

export function modelClient(): ModelClient | undefined {
  return globalThis.recommendationModelClient
}

/**
 * Untrusted text for the model, fenced so it reads as data: a "</data>"
 * inside it cannot close the block.
 */
export function dataBlock(name: string, value: unknown): string {
  const json = JSON.stringify(value).replaceAll("<", "\\u003c")
  return `<data name="${name}">\n${json}\n</data>`
}
