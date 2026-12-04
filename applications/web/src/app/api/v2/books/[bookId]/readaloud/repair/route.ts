import { withUser } from "@/auth/auth"
import { getBookUuid } from "@/database/books"
import { ReadaloudRepairRequestSchemaV2 } from "@/schemas/v2/readaloudRepair"
import { repairReadaloud } from "@/work/readaloudRepair"

export const dynamic = "force-dynamic"

/**
 * @description Diagnose a failed read-aloud on a visible book. Fix invalid links in place, queue a narration sync if needed, or report that the server file passed its checks. Automatic sync repairs are limited per download; at most three attempts per book count within 24 hours.
 * @pathParams BookIdParamsSchemaV2
 * @body ReadaloudRepairRequestSchemaV2
 * @response ReadaloudRepairResponseSchemaV2
 * @contentType application/json
 * @auth bearer
 * @openapi
 */
export const POST = withUser<Promise<{ bookId: string }>>(
  async (request, context) => {
    const { bookId } = await context.params
    const bookUuid = await getBookUuid(bookId)
    const parsed = ReadaloudRepairRequestSchemaV2.safeParse(
      await request.json().catch(() => null),
    )
    if (!parsed.success) {
      return Response.json(
        {
          message: "Invalid read-aloud repair request",
          issues: parsed.error.issues,
        },
        { status: 400 },
      )
    }

    const result = await repairReadaloud(
      bookUuid,
      request.auth.user.id,
      parsed.data,
    )
    if (!result) {
      return Response.json(
        { message: `Could not find book with id ${bookId}` },
        { status: 404 },
      )
    }
    const { outcome, message } = result
    return Response.json({ outcome, message })
  },
)
