import { NextResponse } from "next/server"
import { z } from "zod"

import { recordReleaseSearch } from "@/audit"
import { withHasPermission } from "@/auth/auth"
import { kindleConverter } from "@/requests/convert"
import {
  UuidSchema,
  WorkSchema,
  disabledResponse,
  parseBody,
  requestErrorResponse,
} from "@/requests/http"
import { findLibraryCopies, getEditionNarrators } from "@/requests/library"
import { searchReleases } from "@/requests/packs"
import { rankReleases, recommendPair } from "@/requests/ranking"
import { getRequestRuntime } from "@/requests/runtime"

export const dynamic = "force-dynamic"

/**
 * @summary Find releases of a book for the request picker
 * @desc Returns the copies of the book already in the library (yours, and
 *       ones only on other shelves), every ebook and audiobook release with
 *       flags, best first, and one recommended pair with the reasons for it.
 *       Releases nobody is sharing are left out. A few packs listed without
 *       their files are opened per search, so the book inside one can be
 *       taken instead of the pack being ruled out. Pass `seriesUuid` to
 *       prefer the edition of your other books in that series. The list is
 *       kept for 30 days in your audit trail.
 */
export const POST = withHasPermission("bookRead")(async (request) => {
  const runtime = getRequestRuntime()
  if (!runtime) return disabledResponse()
  const body = await parseBody(
    request,
    z.object({
      work: WorkSchema,
      seriesUuid: UuidSchema.nullable().optional(),
    }),
  )
  if (!body.ok) return body.response
  const userId = request.auth.user.id
  const { work, seriesUuid } = body.data

  try {
    const canConvert = kindleConverter() !== null
    const [library, editionNarrators, ebookReleases, audioReleases] =
      await Promise.all([
        findLibraryCopies(work, userId),
        getEditionNarrators(userId, seriesUuid),
        searchReleases(runtime.adapter, work, "ebook", { canConvert }),
        searchReleases(runtime.adapter, work, "audio", { canConvert }),
      ])
    const context = { work, editionNarrators, canConvert }
    const ebooks = rankReleases(ebookReleases, "ebook", context)
    const audios = rankReleases(audioReleases, "audio", context)
    const recommendation = recommendPair(ebooks, audios, context)
    await recordReleaseSearch(userId, work, ebooks, audios, recommendation)
    return NextResponse.json({ library, ebooks, audios, recommendation })
  } catch (error) {
    return requestErrorResponse(error)
  }
})
