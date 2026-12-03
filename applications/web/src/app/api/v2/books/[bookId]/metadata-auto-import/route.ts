import { NextResponse } from "next/server"

import { nodekitErrorResponse } from "@/app/api/v2/metadata/nodekitErrors"
import { withHasPermission } from "@/auth/auth"
import { type CoverFillResult, fillMissingCovers } from "@/coverAutoFill"
import { getBook, getBookUuid } from "@/database/books"
import { logger } from "@/logging"
import { autoImportMetadata } from "@/metadataAutoImport"
import { queueWritesToFiles } from "@/writeToFiles/fileWriteDistributor"

export const dynamic = "force-dynamic"

type Params = Promise<{ bookId: string }>

export const POST = withHasPermission<Params>("bookUpdate")(async (
  request,
  context,
) => {
  const { bookId } = await context.params
  const bookUuid = await getBookUuid(bookId)

  const book = await getBook(bookUuid, request.auth.user.id)
  if (!book) {
    return NextResponse.json(
      { message: `Could not find book with id ${bookId}` },
      { status: 404 },
    )
  }

  try {
    const result = await autoImportMetadata(book, request.auth.user.id)
    if (result.fields.length) void queueWritesToFiles(book.uuid)

    // The same button that fills blank fields fills blank covers. The fields
    // are already saved, so a failed cover lookup must not report a failure.
    let covers: CoverFillResult | null = null
    try {
      covers = await fillMissingCovers(result.book)
    } catch (error) {
      logger.warn({
        msg: "Cover lookup during metadata auto-import failed",
        bookUuid: book.uuid,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    const updated =
      covers && (covers.filled.length || covers.copied.length)
        ? ((await getBook(book.uuid, request.auth.user.id)) ?? result.book)
        : result.book
    return NextResponse.json({ ...result, book: updated, covers })
  } catch (error) {
    return nodekitErrorResponse(error)
  }
})
