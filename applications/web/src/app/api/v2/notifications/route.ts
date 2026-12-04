import { NextResponse } from "next/server"
import { z } from "zod"

import { withUser } from "@/auth/auth"
import { listUserNotifications } from "@/database/userNotifications"

export const dynamic = "force-dynamic"

const QuerySchema = z.object({
  installId: z.string().min(8).max(200),
  after: z.coerce.number().int().min(0).optional(),
})

/**
 * @summary Notifications for this app install after a cursor
 * @desc For installs without Google push. Returns the account's
 *       notifications newer than `after`, oldest first, and the cursor to
 *       pass next time. Without `after` it returns only the current cursor.
 */
export const GET = withUser(async (request) => {
  const query = QuerySchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  )
  if (!query.success) {
    return NextResponse.json(
      { message: "Invalid notification query", issues: query.error.issues },
      { status: 400 },
    )
  }
  return NextResponse.json(
    await listUserNotifications(
      request.auth.user.id,
      query.data.installId,
      query.data.after ?? null,
    ),
  )
})
