import { NextResponse } from "next/server"

import { withUser } from "@/auth/auth"
import { sendTestNotification } from "@/requests/push"

export const dynamic = "force-dynamic"

type Params = Promise<{ installId: string }>

/**
 * @summary Send a test notification to this app install
 * @desc By Google push when the install registered a token, otherwise
 *       through its notification inbox. Answers how it went out.
 */
export const POST = withUser<Params>(async (request, context) => {
  const { installId } = await context.params
  const result = await sendTestNotification(request.auth.user.id, installId)
  if (result.via === "none" && result.reason === "unknown-install") {
    return NextResponse.json(
      { message: "This device is not registered for notifications" },
      { status: 404 },
    )
  }
  return NextResponse.json(result)
})
