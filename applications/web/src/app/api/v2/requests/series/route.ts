import { NextResponse } from "next/server"
import { z } from "zod"

import { withHasPermission } from "@/auth/auth"
import { refreshSeriesSummary } from "@/catalog/seriesSummary"
import {
  type SeriesBatchResponse,
  type SeriesBatchSkip,
} from "@/catalog/seriesSummaryTypes"
import { getSeriesByUuid } from "@/database/series"
import { getReaderSeriesSummaries } from "@/database/seriesCatalogs"
import { requestCatalogWork } from "@/requests/automatic"
import {
  UuidSchema,
  disabledResponse,
  parseBody,
  requestErrorResponse,
  toRequestView,
} from "@/requests/http"
import { advanceRequests, getRequestRuntime } from "@/requests/runtime"

export const dynamic = "force-dynamic"

/**
 * @summary Request missing books in a series
 * @desc With no positions, consider the whole catalog sequence. Otherwise use catalog
 *       positions, not local numbering. Books already on your shelf, already requested,
 *       or not released are skipped. Selected downloads wait for the household limit.
 */
export const POST = withHasPermission("bookRead")(async (request) => {
  const runtime = getRequestRuntime()
  if (!runtime) return disabledResponse()
  const body = await parseBody(
    request,
    z.object({
      seriesUuid: UuidSchema,
      positions: z.array(z.number().int()).optional(),
    }),
  )
  if (!body.ok) return body.response
  const { seriesUuid, positions } = body.data
  const userId = request.auth.user.id
  if (!(await getSeriesByUuid(seriesUuid, userId))) {
    return NextResponse.json({ message: "Series not found" }, { status: 404 })
  }

  const requests: SeriesBatchResponse["requests"] = []
  const skipped: SeriesBatchSkip[] = []
  try {
    let [series] = await getReaderSeriesSummaries(userId, seriesUuid)
    if (!series) {
      await refreshSeriesSummary(seriesUuid)
      series = (await getReaderSeriesSummaries(userId, seriesUuid))[0]
    }
    const selected = positions && new Set(positions)
    if (series) {
      for (const book of series.books) {
        if (selected && !selected.delete(book.position)) continue
        const result = await requestCatalogWork(
          userId,
          series,
          book,
          runtime.adapter,
        )
        if ("request" in result)
          requests.push(await toRequestView(result.request))
        else
          skipped.push({
            position: book.position,
            title: book.work.title,
            reason: result.reason,
          })
      }
    }
    for (const position of selected ?? []) {
      skipped.push({ position, title: `Book ${position}`, reason: "not-found" })
    }
    return NextResponse.json<SeriesBatchResponse>(
      { requests, skipped },
      { status: 201 },
    )
  } catch (error) {
    return requestErrorResponse(error)
  } finally {
    if (requests.length) void advanceRequests()
  }
})
