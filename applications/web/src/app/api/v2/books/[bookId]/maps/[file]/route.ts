import { downloadMap } from "@/app/api/v2/books/[bookId]/maps/download"
import { withHasPermission } from "@/auth/auth"

export const dynamic = "force-dynamic"

type Params = Promise<{ bookId: string; file: string }>

/**
 * @description Download an original or enhanced image named in the book's current map manifest. Send If-None-Match for a 304 when unchanged.
 * @pathParams BookMapParamsSchemaV2
 * @auth bearer
 * @openapi
 */
export const GET = withHasPermission<Params>("bookRead", {
  allowBasicAuth: true,
})(async (request, context) => {
  const { bookId, file } = await context.params
  return downloadMap(request, request.auth.user.id, bookId, file)
})
