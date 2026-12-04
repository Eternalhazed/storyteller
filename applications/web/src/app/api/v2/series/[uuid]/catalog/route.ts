import { NextResponse } from "next/server"

import { withHasPermission } from "@/auth/auth"
import { getReaderSeriesCatalog } from "@/catalog/seriesListing"
import { type UUID } from "@/uuid"

export const dynamic = "force-dynamic"

type Params = Promise<{ uuid: UUID }>

/**
 * @summary List the catalog's main books for a series in your library
 * @desc Refreshes the stored series summary and shows your matching books and open requests.
 */
export const GET = withHasPermission<Params>("bookList")(async (
  request,
  context,
) => {
  const { uuid } = await context.params
  const listing = await getReaderSeriesCatalog(request.auth.user.id, uuid)
  return listing
    ? NextResponse.json(listing)
    : NextResponse.json({ message: "Series not found" }, { status: 404 })
})
