import { Directory, File } from "expo-file-system"
import { Image } from "expo-image"
import * as SecureStore from "expo-secure-store"

import type { BookWithRelations as ServerBook } from "@storyteller/web/src/database/books"

import { withServerSession } from "@/auth/serverSession"
import {
  type ReaderAccount,
  getLastListBooksResponse,
  storeAccountCatalog,
} from "@/database/accounts"
import {
  getLegacyBooks,
  moveLegacyBookData,
  upsertServerBooks,
} from "@/database/serverBooks"
import { getServer } from "@/database/servers"
import { deepEquals } from "@/deepEquals"
import { logger } from "@/logger"
import { downloadLifecycle } from "@/store/downloadLifecycle"
import { getCoverUrl } from "@/store/serverApi"
import type { UUID } from "@/uuid"

import {
  getLocalAudioBookCoverUrl,
  getLocalBookArchiveUrl,
  getLocalBookCoverUrl,
  getLocalBookExtractedUrl,
  getLocalBookXrayDirectoryUrl,
  getLocalServerMapsDirectoryUrl,
} from "./files"

export function persistServerCatalog(
  account: ReaderAccount,
  books: ServerBook[],
) {
  const { serverUuid, username } = account
  return withServerSession(serverUuid, async () => {
    const server = await getServer(serverUuid)
    if (server.username !== username) return false // Response from a replaced session.

    const baseline = await getLastListBooksResponse(account)
    if (baseline) {
      const previous = new Map(baseline.map((book) => [book.uuid, book]))
      const changed = books.filter(
        (book) => !deepEquals(book, previous.get(book.uuid)),
      )
      await upsertServerBooks(changed, account)
    } else {
      const legacy = new Map(
        (await getLegacyBooks(serverUuid)).map((book) => [book.id, book.uuid]),
      )
      await upsertServerBooks(books, account)
      for (const book of books) {
        const oldUuid = legacy.get(book.id)
        if (!oldUuid || oldUuid === book.uuid) continue
        moveLegacyFiles(oldUuid, book.uuid)
        await moveLegacyBookData(oldUuid, book.uuid, username)
      }

      if (books.length) {
        const token = await SecureStore.getItemAsync(
          `server.${serverUuid}.token`,
        )
        void Image.prefetch(
          books.flatMap((book) => {
            const cover = {
              uuid: book.uuid,
              textCoverSha256:
                book.ebook?.cover?.sha256 ??
                book.readaloud?.cover?.sha256 ??
                null,
              audioCoverSha256: book.audiobook?.cover?.sha256 ?? null,
              serverUpdatedAt: book.updatedAt,
            }
            return [
              getCoverUrl(server.baseUrl, cover, "text"),
              getCoverUrl(server.baseUrl, cover, "audio"),
            ]
          }),
          {
            cachePolicy: "disk",
            headers: { Authorization: `Bearer ${token}` },
          },
        ).catch(() => {})
      }
    }

    await storeAccountCatalog(
      account,
      books,
      downloadLifecycle.active?.bookUuid as UUID | undefined,
    )
    logger.debug(`Synced ${books.length} book(s) from server`)
    return true
  })
}

function moveLegacyFiles(oldUuid: UUID, newUuid: UUID) {
  for (const file of [
    new File(getLocalBookCoverUrl(oldUuid)),
    new File(getLocalAudioBookCoverUrl(oldUuid)),
  ]) {
    if (file.exists) file.delete()
  }
  for (const directory of [
    new Directory(getLocalBookXrayDirectoryUrl(oldUuid)),
    new Directory(getLocalServerMapsDirectoryUrl(oldUuid)),
  ]) {
    if (directory.exists) directory.delete()
  }
  for (const format of ["readaloud", "audiobook", "ebook"] as const) {
    const archive = format === "audiobook" ? Directory : File
    move(
      new archive(getLocalBookArchiveUrl(oldUuid, format)),
      new archive(getLocalBookArchiveUrl(newUuid, format)),
    )
    move(
      new Directory(getLocalBookExtractedUrl(oldUuid, format)),
      new Directory(getLocalBookExtractedUrl(newUuid, format)),
    )
  }
}

function move(source: Directory | File, destination: Directory | File) {
  if (!source.exists || destination.exists) return
  destination.parentDirectory.create({ idempotent: true, intermediates: true })
  if (source instanceof File && destination instanceof File)
    source.move(destination)
  else if (source instanceof Directory && destination instanceof Directory)
    source.move(destination)
}
