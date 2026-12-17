import { type NativeModule, requireNativeModule } from "expo-modules-core"

import { type UUID } from "@/uuid"

import {
  type PlaybackClip,
  type PlaybackClipSource,
  type ReadiumClip,
  type ReadiumLink,
  type ReadiumLocator,
  type ReadiumManifest,
  type ReadiumTextFragment,
  type StorytellerTrack,
} from "./Readium.types"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type EventsMap = Record<string, (...args: any[]) => void>

interface ReadiumEvents extends EventsMap {
  clipChanged(clip: PlaybackClip): void
  isPlayingChanged(event: { isPlaying: boolean }): void
  positionChanged(event: { position: number }): void
  sleepTimerExpired(event: { deadline: number }): void
  trackChanged(event: {
    track: StorytellerTrack
    position: number
    index: number
  }): void
}

export type EpubSearchScope = "read" | "chapter" | "entire"

export type EpubSearchCursor = { resource: number; offset: number }

export type EpubSearchResult = {
  next: EpubSearchCursor | null
  positionLimited: boolean
  hits: {
    group: string
    locator: ReadiumLocator
    before: string
    match: string
    after: string
  }[]
}

export type BookMap = {
  title: string
  uri: string
  width: number
  height: number
}

export type ScannedMap = {
  uri: string
  labels: {
    text: string
    x: number
    y: number
    width: number
    height: number
  }[]
}

declare class ReadiumModule extends NativeModule<ReadiumEvents> {
  getBookMaps(bookUuid: UUID): Promise<BookMap[]>
  scanBookMap(uri: string): Promise<ScannedMap>
  openWikipediaSearch(query: string): Promise<boolean>
  extractArchive(archiveUrl: string, extractedUrl: string): Promise<void>
  openPublication(
    bookUuid: UUID,
    expandedBookUri: string,
    clips?: ReadiumClip[],
  ): Promise<ReadiumManifest | string>
  buildAudiobookManifest(bookUuid: UUID): Promise<ReadiumManifest>
  locateLink(bookUuid: UUID, link: ReadiumLink): Promise<ReadiumLocator>
  getPositions(bookUuid: UUID): Promise<ReadiumLocator[]>
  getResource(bookUuid: UUID, link: ReadiumLink): Promise<string>
  searchEpub(
    bookUuid: UUID,
    query: string,
    scope: EpubSearchScope,
    boundary: ReadiumLocator | null,
    chapter: ReadiumLocator | null,
    cursor: EpubSearchCursor | null,
  ): Promise<EpubSearchResult>
  getClip(bookUuid: UUID, locator: ReadiumLocator): Promise<ReadiumClip>
  getOverlayClips(bookUuid: UUID): Promise<ReadiumClip[]>
  getFragment(
    bookUuid: UUID,
    clipUrl: string,
    position: number,
  ): Promise<ReadiumTextFragment | null>
  getNextFragment(
    bookUuid: UUID,
    locator: ReadiumLocator,
  ): Promise<ReadiumTextFragment | null>
  getPreviousFragment(
    bookUuid: UUID,
    locator: ReadiumLocator,
  ): Promise<ReadiumTextFragment | null>

  loadTracks(tracks: StorytellerTrack[]): Promise<void>
  loadTracksForPlayback(
    tracks: StorytellerTrack[],
    attempt: string,
    format: PlaybackClipSource["format"],
  ): Promise<void>
  recoverNarrationQueue(
    tracks: StorytellerTrack[],
    attempt: string,
    trackIndex: number,
    position: number,
  ): Promise<void>
  /**
   * Attaches a controller to a playback session that is already running (e.g.
   * one started from Android Auto) without re-queueing or seeking the player,
   * so the existing native -> JS event pipeline starts emitting for it. The
   * tracks are used to populate the player's lookup maps; they must match the
   * queue the session is already playing.
   */
  connectToActiveSession(
    tracks: StorytellerTrack[],
    attempt: string,
    format: PlaybackClipSource["format"],
  ): Promise<void>
  getPosition(): Promise<number>
  getCurrentTrack(): Promise<StorytellerTrack | null>
  getCurrentTrackIndex(): Promise<number>
  getTracks(): Promise<StorytellerTrack[]>
  seekTo(relativeUri: string, position: number, skipEmit?: true): Promise<void>
  seekBy(amount: number): Promise<void>
  skip(position: number): Promise<void>
  next(): Promise<void>
  prev(): Promise<void>
  unload(): Promise<void>
  setRate(rate: number): Promise<void>
  setAutomaticRewind(config: {
    enabled: boolean
    afterInterruption: number
    afterBreak: number
  }): Promise<void>
  play(automaticRewind?: boolean): Promise<void>
  pause(): Promise<void>
  setSleepTimer(deadline: number | null): Promise<void>
  getIsPlaying(): Promise<boolean>
  getCurrentClip(): Promise<PlaybackClip | null>
}

// It loads the native module object from the JSI or falls back to
// the bridge module (from NativeModulesProxy) if the remote debugger is on.
export default requireNativeModule<ReadiumModule>("Readium")
