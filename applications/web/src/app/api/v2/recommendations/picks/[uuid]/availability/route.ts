import { NextResponse } from "next/server"
import { z } from "zod"

import { withHasPermission } from "@/auth/auth"
import { getAiConfig } from "@/recommendations/ai"
import {
  disabledRecommendations,
  recommendationErrorResponse,
} from "@/recommendations/http"
import { setPickAvailability } from "@/recommendations/state"
import { toPickView } from "@/recommendations/views"
import { parseBody } from "@/requests/http"
import { REQUEST_FORMATS } from "@/requests/types"
import { type UUID } from "@/uuid"

export const dynamic = "force-dynamic"

type Params = Promise<{ uuid: UUID }>

const AvailabilitySchema = z.object({
  availableFormat: z.enum(REQUEST_FORMATS).nullable(),
})

/**
 * @summary Record which format of a recommendation can be fetched
 * @desc The request picker calls this after searching releases for a
 *       recommendation: `availableFormat` is the one format it found when the
 *       other had no usable release, so the card can say "Audiobook available
 *       · no EPUB yet"; `null` when both were found. A search that finds
 *       neither marks the recommendation `not_found` instead.
 */
export const PUT = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  if (!(await getAiConfig())) return disabledRecommendations()
  const { uuid } = await context.params
  const body = await parseBody(request, AvailabilitySchema)
  if (!body.ok) return body.response
  try {
    const pick = await setPickAvailability(
      request.auth.user.id,
      uuid,
      body.data.availableFormat,
    )
    return NextResponse.json(toPickView(pick))
  } catch (error) {
    return recommendationErrorResponse(error)
  }
})
