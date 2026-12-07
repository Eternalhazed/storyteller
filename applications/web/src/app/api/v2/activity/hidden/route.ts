import { NextResponse } from "next/server"
import { z } from "zod"

import { withHasPermission } from "@/auth/auth"
import { setRequestsHiddenFromHome } from "@/database/bookRequests"
import { UuidSchema, parseBody } from "@/requests/http"
import { setSyncsHiddenFromHome } from "@/syncs"

export const dynamic = "force-dynamic"

const HiddenSchema = z.object({
  hidden: z.boolean(),
  requests: z.array(UuidSchema).max(500).default([]),
  syncs: z
    .array(z.object({ bookUuid: UuidSchema, jobUuid: UuidSchema.nullable() }))
    .max(500)
    .default([]),
})

/**
 * @summary Hide book activity from Home, or show it again
 * @desc Takes your requests and narration syncs off Home's activity strip
 *       (`hidden: true`), or puts them back (`hidden: false`, for Undo).
 *       Nothing is stopped or closed: hidden requests keep downloading,
 *       importing, syncing and notifying, and everything stays in Book
 *       activity. A sync names the job you saw (`jobUuid` from
 *       `GET /api/v2/syncs`), so a newer sync of that book shows again.
 *       Requests that aren't yours and books you can't see are ignored.
 */
export const PUT = withHasPermission("bookRead")(async (request) => {
  const body = await parseBody(request, HiddenSchema)
  if (!body.ok) return body.response
  const userId = request.auth.user.id
  const { hidden, requests, syncs } = body.data
  await setRequestsHiddenFromHome(userId, requests, hidden)
  await setSyncsHiddenFromHome(userId, syncs, hidden)
  return new NextResponse(null, { status: 204 })
})
