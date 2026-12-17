import { withHasPermission } from "@/auth/auth"

import { downloadMap } from "./download"

export const dynamic = "force-dynamic"

type Params = Promise<{ bookId: string }>

/**
 * @description Get a book's map manifest. An empty list means no maps were found. Returns 404 before processing or 304 for a matching If-None-Match.
 * @pathParams BookIdParamsSchemaV2
 * @response BookMapsSchemaV2
 * @auth bearer
 * @openapi
 */
export const GET = withHasPermission<Params>("bookRead", {
  allowBasicAuth: true,
})(async (request, context) => {
  const { bookId } = await context.params
  return downloadMap(request, request.auth.user.id, bookId)
})

/**
 * @description Check whether a book's map manifest is available without downloading it.
 * @pathParams BookIdParamsSchemaV2
 * @auth bearer
 * @openapi
 */
export const HEAD: typeof GET = async (request, context) => {
  const response = await GET(request, context)
  if (!response || response.body === null) return response
  await response.body.cancel()
  return new Response(null, {
    status: response.status,
    headers: response.headers,
  })
}
