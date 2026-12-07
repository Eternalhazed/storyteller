import { describe, expect, it } from "vitest"

import {
  type RedditPost,
  bestThreads,
  retryQuery,
  shortQuery,
} from "@/recommendations/reddit"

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
  const post = (title: string, comments: number, score = 10): RedditPost => ({
    id: title,
    url: `https://www.reddit.com/r/books/comments/${title.length}/`,
    subreddit: "books",
    title,
    score,
    comments,
  })

  it("ranks titles that share the request's words first, keeps only plain requests besides, and drops the rest", () => {
    const ranked = bestThreads(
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
    )
    expect(ranked.map((each) => each.title)).toEqual([
      "Sharpe and Victorian soldiers",
      "1800s Era Military Army Fiction",
      "Aspiring nerd seeks series recommendations",
      "Books similar to the Flashman series",
    ])
  })

  it("counts a word of the named book as relevant", () => {
    const ranked = bestThreads(
      [post("Big fantasy epics", 90), post("Hornblower read-alikes", 6)],
      "Napoleonic naval series",
      "Hornblower",
    )
    expect(ranked.map((each) => each.title)).toEqual(["Hornblower read-alikes"])
  })
})
