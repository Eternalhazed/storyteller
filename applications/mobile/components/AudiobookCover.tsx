import { skipToken } from "@reduxjs/toolkit/query"
import { documentDirectory } from "expo-file-system/legacy"
import { Image, type ImageStyle } from "expo-image"
import { type StyleProp } from "react-native"

import { type BookWithRelations } from "@/database/books"
import {
  useGetServerAccessTokenQuery,
  useGetServerQuery,
} from "@/store/localApi"
import { getCoverUrl } from "@/store/serverApi"

interface Props {
  book: BookWithRelations
  style?: StyleProp<ImageStyle>
}

export function AudiobookCover({ book, style }: Props) {
  const { data: server } = useGetServerQuery(
    book?.serverUuid ? { uuid: book.serverUuid } : skipToken,
  )
  const { data: accessToken } = useGetServerAccessTokenQuery(
    book?.serverUuid
      ? {
          serverUuid: book.serverUuid,
        }
      : skipToken,
  )

  // Imported read-alongs usually have portrait art but no separate audio image.
  const useTextArt =
    !book.audiobookCoverUrl &&
    !book.audioCoverSha256 &&
    !!(book.ebookCoverUrl || book.textCoverSha256)
  const local = useTextArt ? book.ebookCoverUrl : book.audiobookCoverUrl
  const audiobookCoverUrl = local
    ? new URL(local, documentDirectory!).toString()
    : server
      ? getCoverUrl(server.baseUrl, book, useTextArt ? "text" : "audio")
      : null

  if (!audiobookCoverUrl) return null

  return (
    <Image
      recyclingKey={`${book.uuid}:${useTextArt ? "text" : "audio"}`}
      cachePolicy="memory-disk"
      style={[
        {
          flex: 1,
          height: "100%",
          width: "100%",
        },
        style,
      ]}
      alt=""
      aria-hidden
      contentFit={useTextArt ? "contain" : "cover"}
      source={{
        uri: audiobookCoverUrl,
        ...(!local && accessToken
          ? { headers: { Authorization: `Bearer ${accessToken}` } }
          : {}),
      }}
    />
  )
}
