import { NextResponse } from "next/server"

import { withHasPermission } from "@/auth/auth"
import { getReaderSyncs } from "@/syncs"

export const dynamic = "force-dynamic"

/**
 * @summary List narration syncs for the signed-in reader
 * @desc Includes visible books the reader started or requested, except books
 *       already shown in their open requests.
 */
export const GET = withHasPermission("bookRead")(async (request) => {
  const syncs = await getReaderSyncs(request.auth.user.id)
  return NextResponse.json(
    { syncs },
    { headers: { "Cache-Control": "private, no-store" } },
  )
})
