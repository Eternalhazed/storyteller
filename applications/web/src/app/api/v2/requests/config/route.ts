import { NextResponse } from "next/server"
import { z } from "zod"

import { withHasPermission } from "@/auth/auth"
import { db } from "@/database/connection"
import { UuidSchema, parseBody, requestErrorResponse } from "@/requests/http"
import { getRequestRuntime } from "@/requests/runtime"
import {
  getAutoReplaceStalled,
  getRequestCollection,
  setAutoReplaceStalled,
  setRequestCollection,
} from "@/requests/service"

export const dynamic = "force-dynamic"

/**
 * @summary Whether you can request books here, and where they go
 * @desc `enabled` is false when the server has no acquisition adapter; every
 *       request control should then be hidden. `collections` are the
 *       private collections you belong to, any of which can be your shelf
 *       for requested books.
 *       `autoReplaceStalled` reflects whether stalled downloads may switch versions.
 */
export const GET = withHasPermission("bookRead")(async (request) => {
  const userId = request.auth.user.id
  const autoReplaceStalled = await getAutoReplaceStalled(userId)
  if (!getRequestRuntime()) {
    return NextResponse.json({
      enabled: false,
      collection: null,
      collections: [],
      autoReplaceStalled,
    })
  }
  const collections = await db
    .selectFrom("collection")
    .innerJoin(
      "collectionToUser",
      "collectionToUser.collectionUuid",
      "collection.uuid",
    )
    .select(["collection.uuid", "collection.name"])
    .where("collectionToUser.userId", "=", userId)
    .where("collection.public", "=", false)
    .orderBy("collection.name")
    .execute()
  return NextResponse.json({
    enabled: true,
    collection: await getRequestCollection(userId),
    collections,
    autoReplaceStalled,
  })
})

/** @summary Update the request shelf or automatic stalled-download replacement */
export const PUT = withHasPermission("bookRead")(async (request) => {
  const body = await parseBody(
    request,
    z
      .object({
        collection: UuidSchema.optional(),
        autoReplaceStalled: z.boolean().optional(),
      })
      .refine(
        ({ collection, autoReplaceStalled }) =>
          collection !== undefined || autoReplaceStalled !== undefined,
        "Set a request shelf or a stalled-download preference",
      ),
  )
  if (!body.ok) return body.response
  try {
    const userId = request.auth.user.id
    const { collection, autoReplaceStalled } = body.data
    if (collection !== undefined) await setRequestCollection(userId, collection)
    if (autoReplaceStalled !== undefined)
      await setAutoReplaceStalled(userId, autoReplaceStalled)
    return new Response(null, { status: 204 })
  } catch (error) {
    return requestErrorResponse(error)
  }
})
