import { NextResponse } from "next/server"
import { z } from "zod"

import { withHasPermission } from "@/auth/auth"
import { getSeriesByUuid } from "@/database/series"
import {
  getSeriesAutomation,
  updateSeriesAutomation,
} from "@/database/seriesAutomation"
import { parseBody } from "@/requests/http"
import { type UUID } from "@/uuid"

export const dynamic = "force-dynamic"
type Params = Promise<{ uuid: UUID }>

/** @summary Read your automatic request settings for a series */
export const GET = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  const { uuid } = await context.params
  const userId = request.auth.user.id
  if (!(await getSeriesByUuid(uuid, userId))) {
    return NextResponse.json({ message: "Series not found" }, { status: 404 })
  }
  return NextResponse.json(await getSeriesAutomation(userId, uuid))
})

/**
 * @summary Set your automatic request settings for a series
 * @desc Send either or both switches. Omitted values are left unchanged.
 */
export const PUT = withHasPermission<Params>("bookRead")(async (
  request,
  context,
) => {
  const { uuid } = await context.params
  const userId = request.auth.user.id
  if (!(await getSeriesByUuid(uuid, userId))) {
    return NextResponse.json({ message: "Series not found" }, { status: 404 })
  }
  const body = await parseBody(
    request,
    z
      .object({
        keepNextReady: z.boolean().optional(),
        getNewReleases: z.boolean().optional(),
      })
      .refine(
        ({ keepNextReady, getNewReleases }) =>
          keepNextReady !== undefined || getNewReleases !== undefined,
        "Set at least one automatic request option",
      ),
  )
  if (!body.ok) return body.response
  return NextResponse.json(
    await updateSeriesAutomation(userId, uuid, body.data),
  )
})
