import { NextResponse } from "next/server"
import { z } from "zod"

import { getAuditTrail } from "@/audit"
import { withHasPermission } from "@/auth/auth"
import { UuidSchema, utcTimestamp } from "@/requests/http"

export const dynamic = "force-dynamic"

const QuerySchema = z.object({
  userId: UuidSchema,
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

/**
 * @summary One reader's reading helper traces and release searches
 * @desc Admin only. For the reader in `userId`, newest first and at most
 *       `limit` (default 50, up to 200) of each: every reading helper turn
 *       (their latest message, the reply, the limits in force, the model,
 *       each tool call with its input and the start of its result, the
 *       picks left out and why, the picks shown, the cost in micro-dollars,
 *       and the error when the turn failed), and every release search the
 *       request picker made (each release's identity, title, seeders, file
 *       types, flags and why it was left out, and the recommended pair).
 *       One reader at a time; entries are deleted after 30 days.
 */
export const GET = withHasPermission("settingsUpdate")(async (request) => {
  const query = QuerySchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  )
  if (!query.success) {
    return NextResponse.json(
      { message: "Pass the reader's userId, and a limit from 1 to 200" },
      { status: 400 },
    )
  }
  const { helperTurns, releaseSearches } = await getAuditTrail(
    query.data.userId,
    query.data.limit,
  )
  return NextResponse.json(
    {
      userId: query.data.userId,
      helperTurns: helperTurns.map((turn) => ({
        ...turn,
        createdAt: utcTimestamp(turn.createdAt),
      })),
      releaseSearches: releaseSearches.map((search) => ({
        ...search,
        createdAt: utcTimestamp(search.createdAt),
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  )
})
