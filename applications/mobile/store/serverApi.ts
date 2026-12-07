import {
  type FetchArgs as BaseFetchArgs,
  type FetchBaseQueryError,
  type FetchBaseQueryMeta,
  type QueryReturnValue,
  createApi,
  fetchBaseQuery,
} from "@reduxjs/toolkit/query/react"

import { type SeriesCatalogResult } from "@storyteller/web/src/catalog/seriesListing"
import {
  type SeriesAutomation,
  type SeriesBatchResponse,
  type SeriesSummariesResponse,
} from "@storyteller/web/src/catalog/seriesSummaryTypes"
import {
  type BookDetailsView,
  type BookWithRelations,
} from "@storyteller/web/src/database/books"
import { type Position } from "@storyteller/web/src/database/positions"
import { type Status } from "@storyteller/web/src/database/statuses"
import {
  type HelperConfig,
  type HelperMessage,
  type HelperTurn,
} from "@storyteller/web/src/recommendations/helper"
import { type ConversationLimits } from "@storyteller/web/src/recommendations/limits"
import {
  type AskResult,
  type InterviewView,
  type PickView,
  type ReaderPickState,
  type RecommendationHistoryView,
  type RecommendationPreferences,
  type RecommendationsView,
  type RoundView,
  type StartRoundInput,
} from "@storyteller/web/src/recommendations/types"
import { type RequestView } from "@storyteller/web/src/requests/http"
import { type LibraryCopy } from "@storyteller/web/src/requests/library"
import {
  type RankedRelease,
  type Recommendation,
} from "@storyteller/web/src/requests/ranking"
import {
  type ChosenWork,
  type Release,
  type RequestFormat,
  type RequestInput,
  type RequestKind,
} from "@storyteller/web/src/requests/types"
import type { ReaderSync } from "@storyteller/web/src/syncs"

import { readServerSession, withServerSession } from "@/auth/serverSession"
import {
  type ReaderAccount,
  accountListsBook,
  setAccountBookRating,
} from "@/database/accounts"
import { type UserBookRating } from "@/database/schema"
import { upsertServerBooks } from "@/database/serverBooks"
import { storeSeriesSummaries } from "@/database/series"
import { getServer } from "@/database/servers"
import { type ReadiumLocator } from "@/modules/readium/src/Readium.types"
import { type UUID } from "@/uuid"
import { persistServerCatalog } from "./persistence/serverCatalog"

import { localApi } from "./localApi"
import type {
  ReadaloudRepairReason,
  ReadaloudRepairResult,
} from "./readaloudRepairState"

interface FetchArgs extends BaseFetchArgs {
  serverUuid: UUID
  username?: string
}

type AccountFetchMeta = FetchBaseQueryMeta & { readerAccount?: ReaderAccount }

/** Account-scoped shelf metadata and ordered manual membership from /shelves. */
export interface ServerShelf {
  uuid: UUID
  name: string
  filter: unknown | null
  filterIssues?: unknown[]
  books: { bookUuid: UUID; position: number }[]
  createdAt: string
  updatedAt: string
}

type RequestServer = { serverUuid: UUID }
type RequestKey = RequestServer & { requestUuid: UUID }
type PickKey = RequestServer & { recommendationUuid: UUID }
type RoundKey = RequestServer & { roundUuid: UUID }
type RequestSearch = RequestServer & { work: ChosenWork; seriesUuid?: UUID }
type ReleaseRef = Pick<Release, "source" | "id" | "kind">

export type RequestConfig = {
  enabled: boolean
  collection: UUID | null
  collections: { uuid: UUID; name: string }[]
  autoReplaceStalled: boolean
}

export type RequestSearchResult = {
  library: { mine: LibraryCopy[]; elsewhere: LibraryCopy[] }
  ebooks: RankedRelease[]
  audios: RankedRelease[]
  recommendation: Recommendation
}

type CreateRequest = RequestServer & {
  kind: RequestKind
  input: RequestInput
  work: ChosenWork
  ebook?: ReleaseRef | null
  audio?: ReleaseRef | null
  bookUuid?: UUID
}

type RequestDetail = RequestView & {
  events: { kind: string; message: string; createdAt: string }[]
}

function requestTag(serverUuid: UUID, requestUuid?: UUID) {
  return {
    type: "Requests" as const,
    id: requestUuid ? `${serverUuid}:${requestUuid}` : serverUuid,
  }
}

function syncTag(serverUuid: UUID) {
  return { type: "Syncs" as const, id: serverUuid }
}

function changedRequest(result: RequestView | undefined, args: RequestKey) {
  return result
    ? [
        requestTag(args.serverUuid),
        requestTag(args.serverUuid, args.requestUuid),
        syncTag(args.serverUuid),
      ]
    : []
}

function recommendationTag(serverUuid: UUID, key?: UUID | "preferences") {
  return {
    type: "Recommendations" as const,
    id: key ? `${serverUuid}:${key}` : serverUuid,
  }
}

export const serverApi = createApi({
  reducerPath: "serverApi",
  tagTypes: ["Requests", "RequestConfig", "Recommendations", "Syncs"],
  async baseQuery(
    args: FetchArgs,
    baseQueryApi,
    extraOptions?: { auth?: boolean },
  ): Promise<QueryReturnValue<unknown, FetchBaseQueryError, AccountFetchMeta>> {
    const { serverUuid, username, ...request } = args
    const { server, token } = await readServerSession(serverUuid)
    if (username !== undefined && username !== server.username) {
      return {
        error: {
          status: "CUSTOM_ERROR" as const,
          error: "Server account changed",
        },
      }
    }
    const readerAccount = server.username
      ? { serverUuid, username: server.username }
      : undefined

    const makeRequest = fetchBaseQuery({
      baseUrl: new URL("/api/v2", server.baseUrl).toString(),
      prepareHeaders(headers) {
        if (extraOptions?.auth === false || !token) return
        headers.set("Authorization", `Bearer ${token}`)
      },
      // We use token based auth on mobile. We want to
      // prompt users to log in and produce a mobile app token
      // after upgrading, so we specifically prevent sending
      // cookies, even if there was a valid cookie on
      // device from the v1 auth system
      credentials: "omit",
    })

    const result = await makeRequest(request, baseQueryApi, extraOptions ?? {})
    return result.meta && readerAccount
      ? { ...result, meta: { ...result.meta, readerAccount } }
      : result
  },
  endpoints: (build) => ({
    getRecommendationsConfig: build.query<HelperConfig, RequestServer>({
      query: ({ serverUuid }) => ({
        url: "/recommendations/config",
        serverUuid,
        timeout: 5_000,
      }),
      keepUnusedDataFor: 3600,
    }),
    getRecommendations: build.query<RecommendationsView, RequestServer>({
      query: ({ serverUuid }) => ({
        url: "/recommendations",
        serverUuid,
        timeout: 5_000,
      }),
      providesTags: (_result, _error, { serverUuid }) => [
        recommendationTag(serverUuid),
      ],
      keepUnusedDataFor: 3600,
    }),
    getRecommendationHistory: build.query<
      RecommendationHistoryView,
      RequestServer
    >({
      query: ({ serverUuid }) => ({
        url: "/recommendations/history",
        serverUuid,
      }),
      providesTags: (_result, _error, { serverUuid }) => [
        recommendationTag(serverUuid),
      ],
    }),
    startRecommendationRound: build.mutation<
      RoundView,
      RequestServer & StartRoundInput
    >({
      query: ({ serverUuid, ...body }) => ({
        url: "/recommendations/rounds",
        serverUuid,
        method: "POST",
        body,
      }),
      invalidatesTags: (result, _error, { serverUuid, answers }) =>
        result
          ? [
              recommendationTag(serverUuid),
              ...(answers?.saveAsUsual
                ? [recommendationTag(serverUuid, "preferences")]
                : []),
            ]
          : [],
    }),
    getRecommendationRound: build.query<
      RoundView & { picks: PickView[] },
      RoundKey
    >({
      query: ({ serverUuid, roundUuid }) => ({
        url: `/recommendations/rounds/${roundUuid}`,
        serverUuid,
      }),
      providesTags: (_result, _error, { serverUuid }) => [
        recommendationTag(serverUuid),
      ],
    }),
    getRecommendationPick: build.query<PickView, PickKey>({
      query: ({ serverUuid, recommendationUuid }) => ({
        url: `/recommendations/picks/${recommendationUuid}`,
        serverUuid,
        timeout: 5_000,
      }),
      providesTags: (_result, _error, { serverUuid, recommendationUuid }) => [
        recommendationTag(serverUuid, recommendationUuid),
      ],
    }),
    setRecommendationPickState: build.mutation<
      PickView,
      PickKey & { state: ReaderPickState; reason?: string; rating?: number }
    >({
      query: ({ serverUuid, recommendationUuid, ...body }) => ({
        url: `/recommendations/picks/${recommendationUuid}`,
        serverUuid,
        method: "PUT",
        body,
      }),
      invalidatesTags: (result, _error, { serverUuid, recommendationUuid }) =>
        result
          ? [
              recommendationTag(serverUuid),
              recommendationTag(serverUuid, recommendationUuid),
            ]
          : [],
    }),
    setRecommendationPickAvailability: build.mutation<
      PickView,
      PickKey & { availableFormat: RequestFormat | null }
    >({
      query: ({ serverUuid, recommendationUuid, ...body }) => ({
        url: `/recommendations/picks/${recommendationUuid}/availability`,
        serverUuid,
        method: "PUT",
        body,
      }),
      invalidatesTags: (result, _error, { serverUuid, recommendationUuid }) =>
        result
          ? [
              recommendationTag(serverUuid),
              recommendationTag(serverUuid, recommendationUuid),
            ]
          : [],
    }),
    getRecommendationPreferences: build.query<
      RecommendationPreferences,
      RequestServer
    >({
      query: ({ serverUuid }) => ({
        url: "/recommendations/preferences",
        serverUuid,
      }),
      providesTags: (_result, _error, { serverUuid }) => [
        recommendationTag(serverUuid, "preferences"),
      ],
    }),
    setRecommendationPreferences: build.mutation<
      RecommendationPreferences,
      RequestServer & Partial<RecommendationPreferences>
    >({
      query: ({ serverUuid, ...body }) => ({
        url: "/recommendations/preferences",
        serverUuid,
        method: "PUT",
        body,
      }),
      invalidatesTags: (result, _error, { serverUuid }) =>
        result
          ? [
              recommendationTag(serverUuid, "preferences"),
              recommendationTag(serverUuid),
            ]
          : [],
    }),
    getRecommendationInterview: build.query<InterviewView, RequestServer>({
      query: ({ serverUuid }) => ({
        url: "/recommendations/interview",
        serverUuid,
      }),
      providesTags: (_result, _error, { serverUuid }) => [
        recommendationTag(serverUuid, "preferences"),
        recommendationTag(serverUuid),
      ],
    }),
    askForBooks: build.mutation<AskResult, RequestServer & { text: string }>({
      query: ({ serverUuid, text }) => ({
        url: "/ask",
        serverUuid,
        method: "POST",
        body: { text },
      }),
      invalidatesTags: (result, _error, { serverUuid }) =>
        result?.intent === "next" || result?.intent === "wish"
          ? [recommendationTag(serverUuid)]
          : [],
    }),
    getHelperOpening: build.query<HelperTurn, RequestServer>({
      query: ({ serverUuid }) => ({
        url: "/helper",
        serverUuid,
        timeout: 5_000,
      }),
      keepUnusedDataFor: 0,
    }),
    sendHelperMessage: build.mutation<
      HelperTurn,
      RequestServer & {
        messages: HelperMessage[]
        limits: ConversationLimits
      }
    >({
      query: ({ serverUuid, messages, limits }) => ({
        url: "/helper",
        serverUuid,
        method: "POST",
        body: { messages, limits },
      }),
      invalidatesTags: (turn, _error, { serverUuid }) =>
        turn?.result?.intent === "next" || turn?.result?.intent === "wish"
          ? [recommendationTag(serverUuid)]
          : [],
    }),
    transcribeHelperAudio: build.mutation<
      { text: string },
      RequestServer & { audio: FormData }
    >({
      query: ({ serverUuid, audio }) => ({
        url: "/helper/transcribe",
        serverUuid,
        method: "POST",
        body: audio,
        timeout: 95_000,
      }),
    }),
    getRequestConfig: build.query<RequestConfig, RequestServer>({
      query: ({ serverUuid }) => ({ url: "/requests/config", serverUuid }),
      providesTags: (_result, _error, { serverUuid }) => [
        { type: "RequestConfig", id: serverUuid },
      ],
    }),
    updateRequestConfig: build.mutation<
      void,
      RequestServer &
        (
          | { collection: UUID; autoReplaceStalled?: boolean }
          | { collection?: UUID; autoReplaceStalled: boolean }
        )
    >({
      query: ({ serverUuid, ...body }) => ({
        url: "/requests/config",
        serverUuid,
        method: "PUT",
        body,
      }),
      invalidatesTags: (_result, error, { serverUuid }) =>
        error ? [] : [{ type: "RequestConfig", id: serverUuid }],
    }),
    listSeriesSummaries: build.query<SeriesSummariesResponse, ReaderAccount>({
      async queryFn(account, { dispatch }, _, baseQuery) {
        const result = await baseQuery({
          url: "/series/catalogs",
          ...account,
          timeout: 5_000,
        })
        if (result.error) return { error: result.error }
        const data = result.data as SeriesSummariesResponse
        await withServerSession(account.serverUuid, async () => {
          if (
            (await getServer(account.serverUuid)).username !== account.username
          )
            return
          await storeSeriesSummaries(account, data.series)
          dispatch(localApi.util.invalidateTags(["Series"]))
        })
        return { data }
      },
    }),
    getSeriesCatalog: build.query<
      SeriesCatalogResult,
      ReaderAccount & { seriesUuid: UUID }
    >({
      query: ({ seriesUuid, ...account }) => ({
        url: `/series/${seriesUuid}/catalog`,
        ...account,
        timeout: 10_000,
      }),
      async onQueryStarted(
        { seriesUuid: _, ...account },
        { dispatch, queryFulfilled },
      ) {
        try {
          await queryFulfilled
        } catch {
          return // Keep the cached summary when the catalog lookup fails.
        }
        // The detail endpoint refreshes the server's stored summary. A books
        // sync might already be fetching the snapshot from before that refresh.
        await dispatch(
          serverApi.util.getRunningQueryThunk("listSeriesSummaries", account),
        )
        await dispatch(
          serverApi.endpoints.listSeriesSummaries.initiate(account, {
            subscribe: false,
            forceRefetch: true,
          }),
        )
      },
      providesTags: (_result, _error, { serverUuid }) => [
        requestTag(serverUuid),
      ],
    }),
    getSeriesAutomation: build.query<
      SeriesAutomation,
      ReaderAccount & { seriesUuid: UUID }
    >({
      query: ({ seriesUuid, ...account }) => ({
        url: `/series/${seriesUuid}/automation`,
        ...account,
      }),
    }),
    updateSeriesAutomation: build.mutation<
      SeriesAutomation,
      ReaderAccount & { seriesUuid: UUID; settings: Partial<SeriesAutomation> }
    >({
      query: ({ seriesUuid, settings, ...account }) => ({
        url: `/series/${seriesUuid}/automation`,
        ...account,
        method: "PUT",
        body: settings,
      }),
      async onQueryStarted(
        { settings: _, ...account },
        { dispatch, queryFulfilled },
      ) {
        try {
          const { data } = await queryFulfilled
          await dispatch(
            serverApi.util.upsertQueryData(
              "getSeriesAutomation",
              account,
              data,
            ),
          )
        } catch {
          // Retain the last saved preferences; the screen reports the refusal.
        }
      },
    }),
    requestSeries: build.mutation<
      SeriesBatchResponse,
      ReaderAccount & { seriesUuid: UUID; positions?: number[] }
    >({
      query: ({ serverUuid, username, ...body }) => ({
        url: "/requests/series",
        serverUuid,
        username,
        method: "POST",
        body,
      }),
      // A refusal can occur partway through a batch; refetch the actual requests.
      invalidatesTags: (_result, _error, { serverUuid }) => [
        requestTag(serverUuid),
      ],
    }),
    listRequests: build.query<RequestView[], RequestServer & { open?: true }>({
      query: ({ serverUuid, open }) => ({
        url: "/requests",
        serverUuid,
        ...(open ? { params: { open: true } } : {}),
      }),
      providesTags: (_result, _error, { serverUuid }) => [
        requestTag(serverUuid),
      ],
    }),
    listSyncs: build.query<{ syncs: ReaderSync[] }, RequestServer>({
      query: ({ serverUuid }) => ({ url: "/syncs", serverUuid }),
      providesTags: (_result, _error, { serverUuid }) => [syncTag(serverUuid)],
    }),
    getRequest: build.query<RequestDetail, RequestKey>({
      query: ({ serverUuid, requestUuid }) => ({
        url: `/requests/${requestUuid}`,
        serverUuid,
      }),
      providesTags: (_result, _error, { serverUuid, requestUuid }) => [
        requestTag(serverUuid, requestUuid),
      ],
    }),
    searchRequestReleases: build.mutation<RequestSearchResult, RequestSearch>({
      query: ({ serverUuid, ...body }) => ({
        url: "/requests/search",
        serverUuid,
        method: "POST",
        body,
      }),
    }),
    createRequest: build.mutation<RequestView, CreateRequest>({
      query: ({ serverUuid, ...body }) => ({
        url: "/requests",
        serverUuid,
        method: "POST",
        body,
      }),
      invalidatesTags: (result, _error, { serverUuid, input }) =>
        result
          ? [
              requestTag(serverUuid),
              syncTag(serverUuid),
              ...(input.recommendationUuid
                ? [
                    recommendationTag(serverUuid),
                    recommendationTag(serverUuid, input.recommendationUuid),
                  ]
                : []),
            ]
          : [],
    }),
    addRequestCopyToShelf: build.mutation<
      void,
      RequestServer & { work: ChosenWork; bookUuid: UUID }
    >({
      query: ({ serverUuid, ...body }) => ({
        url: "/requests/add-to-shelf",
        serverUuid,
        method: "POST",
        body,
      }),
    }),
    replaceRequestRelease: build.mutation<
      RequestView,
      RequestKey & { format: RequestFormat; release: ReleaseRef }
    >({
      query: ({ serverUuid, requestUuid, ...body }) => ({
        url: `/requests/${requestUuid}/release`,
        serverUuid,
        method: "POST",
        body,
      }),
      invalidatesTags: (result, _error, args) => changedRequest(result, args),
    }),
    retryRequestSync: build.mutation<
      RequestView & { message: string | null },
      RequestKey
    >({
      query: ({ serverUuid, requestUuid }) => ({
        url: `/requests/${requestUuid}/retry-sync`,
        serverUuid,
        method: "POST",
      }),
      transformResponse: (request: RequestView, meta) => ({
        ...request,
        message:
          meta?.response?.headers.get("X-Narration-Retry-Message") ?? null,
      }),
      invalidatesTags: (result, _error, args) => changedRequest(result, args),
    }),
    dismissRequest: build.mutation<RequestView, RequestKey>({
      query: ({ serverUuid, requestUuid }) => ({
        url: `/requests/${requestUuid}/dismiss`,
        serverUuid,
        method: "POST",
      }),
      invalidatesTags: (result, _error, args) => changedRequest(result, args),
    }),
    setActivityHiddenFromHome: build.mutation<
      void,
      RequestServer & {
        hidden: boolean
        requests: UUID[]
        syncs: { bookUuid: UUID; jobUuid: UUID | null }[]
      }
    >({
      query: ({ serverUuid, ...body }) => ({
        url: "/activity/hidden",
        serverUuid,
        method: "PUT",
        body,
      }),
      invalidatesTags: (_result, error, { serverUuid }) =>
        error ? [] : [requestTag(serverUuid), syncTag(serverUuid)],
    }),
    listShelves: build.query<ServerShelf[], ReaderAccount>({
      query: ({ serverUuid, username }) => ({
        url: "/shelves",
        serverUuid,
        username,
      }),
    }),
    getShelfBooks: build.query<
      BookWithRelations[],
      ReaderAccount & { shelfUuid: UUID; limit?: number }
    >({
      query: ({ serverUuid, username, shelfUuid, limit = 50 }) => ({
        url: `/shelves/${shelfUuid}/books`,
        serverUuid,
        username,
        params: { limit },
      }),
    }),
    createShelf: build.mutation<
      ServerShelf,
      ReaderAccount & { name: string; books: UUID[] }
    >({
      query: ({ serverUuid, username, name, books }) => ({
        url: "/shelves",
        serverUuid,
        username,
        method: "POST",
        body: { name, filter: null, books },
      }),
    }),
    updateShelfBooks: build.mutation<
      ServerShelf,
      ReaderAccount & { shelfUuid: UUID; books: UUID[] }
    >({
      query: ({ serverUuid, username, shelfUuid, books }) => ({
        url: `/shelves/${shelfUuid}`,
        serverUuid,
        username,
        method: "PUT",
        // PUT is partial: omitting name/filter preserves both. `books`
        // replaces all membership and assigns positions in array order.
        body: { books },
      }),
    }),
    listBooks: build.query<
      BookWithRelations[],
      { serverUuid: UUID; username?: string }
    >({
      query: ({ serverUuid, username }) => ({
        url: "/books",
        serverUuid,
        ...(username === undefined ? {} : { username }),
      }),
      async transformResponse(books: BookWithRelations[], meta) {
        if (
          meta?.readerAccount &&
          !(await persistServerCatalog(meta.readerAccount, books))
        )
          return []
        return books
      },
    }),
    updateBookRating: build.mutation<
      null,
      ReaderAccount & { bookUuid: UUID; rating: number | null }
    >({
      async queryFn(
        { serverUuid, username, bookUuid, rating },
        { dispatch },
        _,
        baseQuery,
      ): Promise<
        QueryReturnValue<null, FetchBaseQueryError, AccountFetchMeta>
      > {
        const response = await baseQuery({
          url: `/books/${bookUuid}/rating`,
          serverUuid,
          username,
          timeout: 5_000,
          ...(rating === null
            ? { method: "DELETE" }
            : { method: "PUT", body: { rating } }),
        })
        if (response.error) return { error: response.error }

        // An older list request may still be persisting the pre-edit rating.
        await Promise.all([
          dispatch(
            serverApi.util.getRunningQueryThunk("listBooks", { serverUuid }),
          ),
          dispatch(
            serverApi.util.getRunningQueryThunk("listBooks", {
              serverUuid,
              username,
            }),
          ),
        ])
        const userBookRating =
          rating === null ? null : (response.data as UserBookRating)
        await setAccountBookRating(
          { serverUuid, username },
          bookUuid,
          userBookRating,
        )
        dispatch(
          localApi.util.invalidateTags([{ type: "Books", id: bookUuid }]),
        )
        return { data: null }
      },
    }),
    getBook: build.query<BookDetailsView, { serverUuid: UUID; bookUuid: UUID }>(
      {
        async queryFn(
          { bookUuid, serverUuid },
          { dispatch },
          _,
          baseQuery,
        ): Promise<
          QueryReturnValue<
            BookDetailsView,
            FetchBaseQueryError,
            AccountFetchMeta
          >
        > {
          const detail = await baseQuery({
            url: `/books/${bookUuid}`,
            serverUuid,
          })
          if (detail.error) return { error: detail.error }
          const book = detail.data as BookDetailsView
          const account = detail.meta?.readerAccount
          if (account) {
            // A newly delivered book must be in the reader's catalog before
            // the detail response can make it available to local screens.
            if (!(await accountListsBook(account, bookUuid))) {
              const catalog = await dispatch(
                serverApi.endpoints.listBooks.initiate(account, {
                  forceRefetch: true,
                  subscribe: false,
                }),
              )
              if (catalog.error)
                return {
                  error: {
                    status: "CUSTOM_ERROR",
                    error: "Could not refresh the reader's library",
                  },
                }
            }
            await withServerSession(serverUuid, async () => {
              if ((await getServer(serverUuid)).username !== account.username)
                return
              if (await accountListsBook(account, bookUuid)) {
                await upsertServerBooks([book], account)
              }
            })
          }
          dispatch(localApi.util.invalidateTags(["Books"]))
          return { data: book }
        },
      },
    ),
    repairReadaloud: build.mutation<
      ReadaloudRepairResult,
      {
        serverUuid: UUID
        bookUuid: UUID
        reason: ReadaloudRepairReason
        error?: string
        fingerprint?: string | null
      }
    >({
      query: ({ serverUuid, bookUuid, ...body }) => ({
        serverUuid,
        url: `/books/${bookUuid}/readaloud/repair`,
        method: "POST",
        body,
      }),
      invalidatesTags: (result, _error, { serverUuid }) =>
        result?.outcome === "repairing" || result?.outcome === "fixed"
          ? [syncTag(serverUuid), requestTag(serverUuid)]
          : [],
    }),
    updatePosition: build.mutation<
      null,
      {
        bookUuid: UUID
        serverUuid: UUID
        username: string
        locator: ReadiumLocator
        timestamp: number
      }
    >({
      query: ({ bookUuid, serverUuid, username, locator, timestamp }) => ({
        url: `/books/${bookUuid}/positions`,
        serverUuid,
        username,
        method: "POST",
        // The app sets Reading and Read itself, under the reader's finish
        // settings, so the server must not mark a book read at 98%.
        body: {
          locator,
          timestamp,
          autoStatus: false,
        },
      }),
    }),
    getPosition: build.query<
      Position,
      { bookUuid: UUID; serverUuid: UUID; username: string }
    >({
      query: ({ bookUuid, serverUuid, username }) => ({
        url: `/books/${bookUuid}/positions`,
        serverUuid,
        username,
      }),
    }),
    listStatuses: build.query<Status[], { serverUuid: UUID; username: string }>(
      {
        query: ({ serverUuid, username }) => ({
          url: `/statuses`,
          serverUuid,
          username,
        }),
      },
    ),
    updateStatus: build.mutation<
      void,
      { bookUuid: UUID; serverUuid: UUID; statusUuid: UUID; username: string }
    >({
      query: ({ bookUuid, serverUuid, statusUuid, username }) => ({
        url: `/books/${bookUuid}/status`,
        serverUuid,
        username,
        method: "PUT",
        body: {
          status: statusUuid,
        },
      }),
    }),
  }),
})

export const { useListBooksQuery, useLazyGetBookQuery } = serverApi

export function getDownloadUrl(
  baseUrl: string,
  bookUuid: string,
  format: "readaloud" | "audiobook" | "ebook",
) {
  const url = new URL(`/api/v2/books/${bookUuid}/files`, baseUrl)
  url.searchParams.append("format", format)
  return url.toString()
}

export const COVER_SIZES = {
  text: { width: 232, height: 352 },
  audio: { width: 232, height: 232 },
} as const

export function getImageUrl(baseUrl: string, sha256: string, size: number) {
  const url = new URL(`/api/v2/images/${sha256}`, baseUrl)
  url.searchParams.append("s", Math.round(size).toString())
  return url.toString()
}

export function getCoverUrl(
  baseUrl: string,
  book: {
    uuid: string
    textCoverSha256: string | null
    audioCoverSha256: string | null
    serverUpdatedAt: string | null
  },
  kind: "text" | "audio",
): string {
  const sha256 = kind === "text" ? book.textCoverSha256 : book.audioCoverSha256

  if (sha256 === null) {
    return getLegacyCoverUrl(baseUrl, book.uuid, {
      width: COVER_SIZES[kind].width,
      height: COVER_SIZES[kind].height,
      audio: kind === "audio",
      serverUpdatedAt: book.serverUpdatedAt,
    })
  }

  return getImageUrl(
    baseUrl,
    sha256,
    Math.max(COVER_SIZES[kind].height, COVER_SIZES[kind].width),
  )
}

export function getLegacyCoverUrl(
  baseUrl: string,
  bookUuid: string,
  {
    height,
    width,
    audio = false,
    serverUpdatedAt,
  }: {
    height?: number
    width?: number
    audio?: boolean
    serverUpdatedAt?: string | null
  } = {},
) {
  const url = new URL(`/api/v2/books/${bookUuid}/cover`, baseUrl)

  if (audio) {
    url.searchParams.append("audio", "true")
  }
  if (height) {
    url.searchParams.append("h", height.toString())
  }
  if (width) {
    url.searchParams.append("w", width.toString())
  }
  if (serverUpdatedAt) {
    url.searchParams.append("v", new Date(serverUpdatedAt).valueOf().toString())
  }
  return url.toString()
}
