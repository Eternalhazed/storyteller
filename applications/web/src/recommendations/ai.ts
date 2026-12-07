import { getSettings } from "@/database/settings"

export type AiConfig = {
  apiKey: string
  /** The Reading helper and every recommendation round. */
  model: string
  /** Matches imported reading history to the catalog. */
  fastModel: string
  monthlyBudgetUsd: number
  /** Parallel Search key; web search is off without one. */
  webSearchKey: string | null
  /** FetchLayer key; the helper's Reddit thread search is off without one. */
  redditKey: string | null
}

/**
 * The Anthropic key and models recommendations use, or null when no key is
 * set: recommendations and Ask are then off. The key is the one X-Ray uses.
 */
export async function getAiConfig(): Promise<AiConfig | null> {
  const settings = await getSettings()
  const apiKey = settings.xrayAnthropicApiKey?.trim()
  if (!apiKey) return null
  return {
    apiKey,
    model: settings.recommendationModel,
    fastModel: settings.recommendationFastModel,
    monthlyBudgetUsd: settings.recommendationMonthlyBudgetUsd,
    webSearchKey: settings.parallelApiKey?.trim() || null,
    redditKey: settings.fetchlayerApiKey?.trim() || null,
  }
}
