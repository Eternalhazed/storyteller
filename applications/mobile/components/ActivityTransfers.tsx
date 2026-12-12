import { Link } from "expo-router"
import { useState } from "react"
import { View } from "react-native"

import type { BookWithRelations } from "@/database/books"
import {
  useCancelDownloadMutation,
  useDownloadBookMutation,
} from "@/store/localApi"

import { DOWNLOAD_FORMAT_LABEL } from "./bookDownloadState"
import type { Transfer } from "./readingActivity"
import { Button } from "./ui/button"
import { Text } from "./ui/text"

function TransferRow({
  book,
  transfer,
}: {
  book: BookWithRelations
  transfer: Transfer
}) {
  const { format, state } = transfer
  const [cancel, cancellation] = useCancelDownloadMutation()
  const [download, retry] = useDownloadBookMutation()
  const [error, setError] = useState(false)
  const busy = cancellation.isLoading || retry.isLoading
  const label = DOWNLOAD_FORMAT_LABEL[format]
  function run(action: typeof cancel | typeof download) {
    setError(false)
    void action({ bookUuid: book.uuid, format })
      .unwrap()
      .catch(() => setError(true))
  }
  return (
    <View className="gap-1">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className="min-w-32 flex-1 text-sm">
          {label} · {state.label}
        </Text>
        {(state.canResume || state.action === "retry") && (
          <Button
            variant="outline"
            disabled={busy}
            onPress={() => run(download)}
            accessibilityLabel={`Resume ${label} for ${book.title}`}
          >
            <Text>{state.canResume ? "Resume" : "Retry"}</Text>
          </Button>
        )}
        {state.action === "cancel" && (
          <Button
            variant="ghost"
            disabled={busy}
            onPress={() => run(cancel)}
            accessibilityLabel={`Cancel ${label} download for ${book.title}`}
          >
            <Text>Cancel</Text>
          </Button>
        )}
      </View>
      {error && (
        <Text className="text-destructive text-sm" accessibilityRole="alert">
          Couldn’t update the download. Try again.
        </Text>
      )}
    </View>
  )
}

export function ActivityTransfers({
  book,
  transfers,
  named,
}: {
  book: BookWithRelations
  transfers: Transfer[]
  named: boolean
}) {
  return (
    <View className="border-border gap-1 border-b px-3 py-2">
      <Link
        href={{ pathname: "/book/[uuid]", params: { uuid: book.uuid } }}
        accessibilityLabel={`Open ${book.title} details`}
        className="text-primary py-2 font-semibold"
      >
        {named ? "On this device" : book.title}
      </Link>
      {transfers.map((transfer) => (
        <TransferRow key={transfer.format} book={book} transfer={transfer} />
      ))}
    </View>
  )
}
