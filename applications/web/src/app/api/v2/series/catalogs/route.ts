import { NextResponse } from "next/server"

import { withHasPermission } from "@/auth/auth"
import { type SeriesSummariesResponse } from "@/catalog/seriesSummaryTypes"
import { getReaderSeriesSummaries } from "@/database/seriesCatalogs"

export const dynamic = "force-dynamic"

/**
 * @summary List stored catalog summaries for series in your library
 * @desc Returns checked series only, with their main catalog sequence and the
 *       catalog positions of matching books you can see. Does not query the catalog.
 */
export const GET = withHasPermission("bookList")(async (request) => {
  const series = await getReaderSeriesSummaries(request.auth.user.id)
  return NextResponse.json<SeriesSummariesResponse>({ series })
})
