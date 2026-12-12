import type {
  ReadiumLink,
  StorytellerTrack,
} from "@/modules/readium/src/Readium.types"

type Track = Pick<StorytellerTrack, "relativeUri" | "title" | "duration">
type Chapter = { start: number; title: string }
export type AudioTimeline = {
  tracks: readonly Track[]
  starts: number[]
  chapters: Chapter[]
  duration: number
  unit: "Chapter" | "Track"
}

/** All comparisons are on the book clock. A chapter can cross file boundaries. */
export function buildTimeline(
  tracks: readonly Track[],
  toc?: readonly ReadiumLink[] | null,
): AudioTimeline {
  let duration = 0
  const byHref = new Map<string, number>()
  const starts = tracks.map(({ relativeUri, duration: seconds }, index) => {
    const start = duration
    byHref.set(relativeUri, index)
    if (seconds > 0 && Number.isFinite(seconds)) duration += seconds
    return start
  })
  const chapters: Chapter[] = []
  function add(entries: readonly ReadiumLink[]) {
    for (const link of entries) {
      const [href, fragment] = link.href.split("#")
      const trackIndex = byHref.get(href ?? "")
      const time = fragment?.match(
        /(?:^|&)t=(?:npt:)?(\d+(?:\.\d+)?)(?:,|&|$)/,
      )?.[1]
      const seconds = time === undefined ? 0 : Number(time)
      if (
        trackIndex !== undefined &&
        (!fragment?.includes("t=") || time !== undefined) &&
        seconds < tracks[trackIndex]!.duration
      ) {
        chapters.push({
          start: starts[trackIndex]! + seconds,
          title: link.title?.trim() || tracks[trackIndex]!.title,
        })
      }
      if (link.children) add(link.children)
    }
  }
  if (toc) add(toc)
  const unit = chapters.length ? "Chapter" : "Track"
  if (!chapters.length) {
    for (const [i, track] of tracks.entries())
      chapters.push({ start: starts[i]!, title: track.title })
  } else {
    chapters.sort((a, b) => a.start - b.start)
    if (chapters[0]!.start > 0) chapters.unshift({ start: 0, title: "Opening" })
  }
  return {
    tracks,
    starts,
    duration,
    unit,
    chapters: chapters.filter(
      ({ start }, i) => start !== chapters[i + 1]?.start,
    ),
  }
}

export function playbackWindow(
  timeline: AudioTimeline,
  trackIndex: number,
  seconds: number,
) {
  const { starts, duration, chapters, unit } = timeline
  const absolute = Math.min(
    duration,
    (starts[trackIndex] ?? 0) + Math.max(0, seconds),
  )
  const index = Math.max(
    0,
    chapters.findLastIndex((chapter) => chapter.start <= absolute),
  )
  const chapter = chapters[index]
  const start = chapter?.start ?? 0
  const end = chapters[index + 1]?.start ?? duration
  const label = `${unit} ${index + 1} of ${chapters.length}`
  return {
    index,
    start,
    end,
    absolute,
    elapsed: absolute - start,
    duration: end - start,
    title: chapter?.title || label,
    label,
  }
}

export function seekTarget(timeline: AudioTimeline, absolute: number) {
  if (!Number.isFinite(absolute) || !timeline.duration) return null
  const target = Math.max(0, Math.min(absolute, timeline.duration))
  const index = timeline.starts.findLastIndex((start) => start <= target)
  const track = timeline.tracks[index]
  if (!track) return null
  return {
    relativeUri: track.relativeUri,
    position: target - timeline.starts[index]!,
  }
}
