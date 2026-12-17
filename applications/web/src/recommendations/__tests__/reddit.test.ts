import { describe, expect, it, vi } from "vitest"

import { decide, getDeciderKey } from "@/decider/client"
import {
  type RedditPost,
  bestThreads,
  retryQuery,
  shortQuery,
} from "@/recommendations/reddit"

vi.mock("@/decider/client", () => ({
  getDeciderKey: vi.fn().mockResolvedValue(null),
  decide: vi.fn(),
}))

const LONG = "Victorian colonial wars military fiction series like Sharpe"

describe("Reddit search words", () => {
  it("cuts a long request to its four strongest words, named book first, in their order", () => {
    expect(shortQuery(LONG, "Sharpe")).toBe(
      "Victorian colonial military like Sharpe",
    )
  })

  it("drops stopwords and words every book request has", () => {
    expect(shortQuery("good books about the Napoleonic wars", null)).toBe(
      "Napoleonic wars",
    )
    expect(shortQuery("recommend fiction novels like Hornblower", null)).toBe(
      "like Hornblower",
    )
  })

  it("keeps a short query as it is", () => {
    expect(shortQuery("Napoleonic naval series", null)).toBe(
      "Napoleonic naval series",
    )
    expect(shortQuery("series like Sharpe", null)).toBe("series like Sharpe")
  })

  it("retries with the named book alone, else the two strongest words", () => {
    expect(retryQuery(LONG, "Sharpe")).toBe("like Sharpe")
    expect(retryQuery("Victorian colonial wars military fiction", null)).toBe(
      "Victorian colonial",
    )
  })
})

describe("Reddit thread ranking", () => {
  const post = (
    title: string,
    comments: number,
    score = 10,
    subreddit = "books",
  ): RedditPost => ({
    id: `${subreddit}:${title}`,
    url: `https://www.reddit.com/r/${subreddit}/comments/${title.length}/`,
    subreddit,
    title,
    score,
    comments,
  })
  const GENERAL_ONLY = { niche: [], topics: [] }

  it("scores only eligible threads together and breaks relevance ties by tier then engagement", async () => {
    const unrelated = post("Sharpe DVD box set for sale", 900)
    const match = post("What to read after the Flashman papers?", 3)
    const niche = post("Riflemen on campaign", 6, 10, "HistoricalFiction")
    const busy = post("Books about the British army?", 80, 50, "History")
    const quiet = post("Best novels about Sharpe?", 5, 10, "History")
    const borderline = post("Other adventures?", 100)
    vi.mocked(getDeciderKey).mockResolvedValueOnce("key")
    vi.mocked(decide)
      .mockClear()
      .mockResolvedValueOnce({
        model: "test",
        answers: {
          thread_0: { type: "noul", noul: 0.39 },
          thread_1: { type: "noul", noul: 0.84 },
          thread_2: { type: "noul", noul: 0.81 },
          thread_3: { type: "noul", noul: 0.83 },
          thread_4: { type: "noul", noul: 0.92 },
          thread_5: { type: "noul", noul: 0.4 },
        },
      })

    const ranked = await bestThreads(
      [
        unrelated,
        post("Sharpe novels?", 2),
        quiet,
        niche,
        post("Sharpe's real battles", 300, 10, "History"),
        busy,
        match,
        borderline,
      ],
      LONG,
      "Sharpe",
      { niche: ["HistoricalFiction"], topics: ["History"] },
    )
    expect(decide).toHaveBeenCalledTimes(1)
    const [, state, questions] = vi.mocked(decide).mock.calls[0]!
    expect(state).toEqual({ query: LONG, named: "Sharpe" })
    expect(Object.values(questions)).toHaveLength(6)
    const question = questions["thread_4"]
    expect(question?.type).toBe("noul")
    expect(question?.instructions).toContain(match.title)
    expect(question?.instructions).toContain(`r/${match.subreddit}`)
    expect(ranked).toEqual([match, niche, busy, quiet, borderline])
  })

  it("falls back to shared words then plain requests when scoring is unavailable", async () => {
    vi.mocked(getDeciderKey).mockResolvedValueOnce("key")
    vi.mocked(decide).mockResolvedValueOnce(null)
    const ranked = await bestThreads(
      [
        post("Please recommend very disturbing books", 209, 900),
        post("What are you reading this week?", 400, 50),
        post("Books similar to the Flashman series", 30),
        post("1800s Era Military Army Fiction", 5),
        post("Sharpe and Victorian soldiers", 4),
        post("Military thrillers?", 2),
        post("Aspiring nerd seeks series recommendations", 60),
      ],
      LONG,
      "Sharpe",
      GENERAL_ONLY,
    )
    expect(ranked.map((each) => each.title)).toEqual([
      "Sharpe and Victorian soldiers",
      "1800s Era Military Army Fiction",
      "Aspiring nerd seeks series recommendations",
      "Books similar to the Flashman series",
    ])
  })

  it("counts a word of the named book as relevant", async () => {
    const ranked = await bestThreads(
      [post("Big fantasy epics", 90), post("Hornblower read-alikes", 6)],
      "Napoleonic naval series",
      "Hornblower",
      GENERAL_ONLY,
    )
    expect(ranked.map((each) => each.title)).toEqual(["Hornblower read-alikes"])
  })

  it("puts a niche community's thread ahead of a general one with more comments, and topic communities between", async () => {
    const ranked = await bestThreads(
      [
        post("Books like Hornblower?", 400, 900, "books"),
        post("Best WW1 novels like Hornblower?", 30, 40, "ww1"),
        post("Hornblower read-alikes", 8, 12, "AubreyMaturinSeries"),
      ],
      "naval series like Hornblower",
      "Hornblower",
      { niche: ["AubreyMaturinSeries"], topics: ["ww1"] },
    )
    expect(ranked.map((each) => each.subreddit)).toEqual([
      "AubreyMaturinSeries",
      "ww1",
      "books",
    ])
  })

  it("reads a topic community's thread only when its title plainly asks for books", async () => {
    const ranked = await bestThreads(
      [
        post("Hornblower's real battles, explained", 300, 900, "Napoleon"),
        post("Any good Napoleonic novels like Hornblower?", 12, 30, "Napoleon"),
      ],
      "Napoleonic naval series",
      "Hornblower",
      { niche: [], topics: ["Napoleon"] },
    )
    expect(ranked.map((each) => each.title)).toEqual([
      "Any good Napoleonic novels like Hornblower?",
    ])
  })
})
