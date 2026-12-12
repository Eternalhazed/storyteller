import { router } from "expo-router"
import { useState } from "react"
import { ScrollView, View } from "react-native"

import { Button } from "@/components/ui/button"
import { Text } from "@/components/ui/text"
import { describeError } from "@/describeError"
import { type BookFormat } from "@/store/bookOperations"
import {
  useDeleteBookMutation,
  useDownloadBookMutation,
  useGetBookQuery,
} from "@/store/localApi"

const alternatives = [
  { format: "ebook", label: "Read ebook" },
  { format: "audiobook", label: "Listen to audiobook" },
  { format: "readaloud", label: "Open read-along" },
] as const

export function BookOpenRecovery({
  bookUuid,
  format,
  error,
  retry,
}: BookFormat & { error?: string | undefined; retry: () => void }) {
  const { data: book } = useGetBookQuery({ uuid: bookUuid })
  const [remove, { isLoading: removing }] = useDeleteBookMutation()
  const [download, { isLoading: downloading }] = useDownloadBookMutation()
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const status = book?.[format]?.downloadStatus
  const busy = removing || downloading
  const transferActive =
    status === "QUEUED" || status === "DOWNLOADING" || status === "PAUSED"
  const canDownload =
    !!book?.serverUuid &&
    !!status &&
    !transferActive &&
    (format !== "readaloud" || book.readaloud?.status === "ALIGNED")

  async function downloadAgain() {
    setDownloadError(null)
    try {
      if (status === "DOWNLOADED") await remove({ bookUuid, format }).unwrap()
      await download({ bookUuid, format }).unwrap()
      router.replace({ pathname: "/book/[uuid]", params: { uuid: bookUuid } })
    } catch (error) {
      setDownloadError(
        error &&
          typeof error === "object" &&
          "message" in error &&
          typeof error.message === "string"
          ? error.message
          : describeError(error),
      )
    }
  }

  return (
    <ScrollView
      className="bg-background flex-1"
      contentContainerClassName="grow items-center justify-center p-6"
    >
      <View className="w-full max-w-sm gap-4">
        <Text accessibilityRole="header" className="text-xl font-semibold">
          Couldn’t open this book
        </Text>
        <Text className="text-muted-foreground">
          {error ?? "Try opening this format again."}
        </Text>
        {transferActive && (
          <Text className="text-muted-foreground">
            This format is still downloading.
          </Text>
        )}
        {downloadError && (
          <Text accessibilityLiveRegion="polite" className="text-destructive">
            {downloadError}
          </Text>
        )}
        <View className="gap-2">
          <Button disabled={busy} onPress={retry}>
            <Text>Try again</Text>
          </Button>
          {canDownload && (
            <Button
              variant="outline"
              disabled={busy}
              onPress={() => void downloadAgain()}
            >
              <Text>{busy ? "Preparing download…" : "Download again"}</Text>
            </Button>
          )}
          {alternatives.map(({ format: alternative, label }) =>
            format !== alternative &&
            book?.[alternative]?.downloadStatus === "DOWNLOADED" ? (
              <Button
                key={alternative}
                variant="outline"
                disabled={busy}
                onPress={() => {
                  if (
                    alternative === "audiobook" ||
                    (alternative === "readaloud" && format === "audiobook")
                  ) {
                    router.replace({
                      pathname: "/listen/[uuid]",
                      params: { uuid: bookUuid, format: alternative },
                    })
                  } else {
                    router.replace({
                      pathname: "/read/[uuid]",
                      params: { uuid: bookUuid, format: alternative },
                    })
                  }
                }}
              >
                <Text>{label}</Text>
              </Button>
            ) : null,
          )}
          <Button
            variant="ghost"
            disabled={busy}
            onPress={() => {
              if (router.canGoBack()) router.back()
              else router.replace("/")
            }}
          >
            <Text>Go back</Text>
          </Button>
        </View>
      </View>
    </ScrollView>
  )
}
