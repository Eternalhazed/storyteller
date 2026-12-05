import { Star } from "lucide-react-native"
import { Alert, Pressable, View } from "react-native"
import { useCSSVariable } from "uniwind"

import { type ReaderAccount } from "@/database/accounts"
import { type BookWithRelations } from "@/database/books"
import { serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

import { AudibleRating, formatAudibleRating } from "./AudibleRating"
import { formatPersonalRating, getLibraryRatingSlot } from "./libraryRatingSlot"
import { Icon } from "./ui/icon"
import { Text } from "./ui/text"

const stars = [1, 2, 3, 4, 5] as const

function RatingStars({
  bookUuid,
  account,
  rating,
}: {
  bookUuid: UUID
  account: ReaderAccount
  rating: number | null
}) {
  const [updateRating, { isLoading }] = serverApi.useUpdateBookRatingMutation()
  // `currentColor` in an icon's fill does not follow its className.
  const primary = useCSSVariable("--color-primary") as string

  async function save(value: number | null) {
    const { error } = await updateRating({
      ...account,
      bookUuid,
      rating: value,
    })
    if (!error) return
    Alert.alert(
      value === null
        ? "Could not clear your rating"
        : "Could not save your rating",
      "Check your connection to the Storyteller server and try again.",
    )
  }

  function clear() {
    Alert.alert(
      "Clear your rating?",
      "This also removes any review and detailed ratings you saved for this book.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear rating",
          style: "destructive",
          onPress: () => void save(null),
        },
      ],
    )
  }

  return (
    <View className="max-w-full">
      <View className="flex-row flex-wrap items-center gap-x-2">
        <Text className="text-sm font-medium">
          {rating === null
            ? "Rate this book"
            : `Your rating · ${formatPersonalRating(rating)}/5`}
        </Text>
        {rating !== null && (
          <Pressable
            accessibilityRole="button"
            className="min-h-11 justify-center"
            disabled={isLoading}
            onPress={clear}
          >
            <Text className="text-muted-foreground text-xs underline">
              Clear rating
            </Text>
          </Pressable>
        )}
      </View>
      <View className="flex-row">
        {stars.map((star) => {
          const fill = Math.max(0, Math.min(1, (rating ?? 0) - star + 1))
          return (
            <Pressable
              key={star}
              accessibilityLabel={`Rate ${star} ${star === 1 ? "star" : "stars"} out of 5`}
              accessibilityRole="button"
              accessibilityState={{
                selected: rating === star,
                disabled: isLoading,
              }}
              className="active:bg-accent size-11 shrink items-center justify-center rounded-md"
              disabled={isLoading}
              onPress={() => {
                if (rating !== star) void save(star)
              }}
            >
              <View>
                <Icon as={Star} size={20} className="text-muted-foreground" />
                {fill > 0 && (
                  <View
                    className="absolute inset-y-0 left-0 overflow-hidden"
                    style={{ width: 20 * fill }}
                  >
                    <Icon as={Star} size={20} color={primary} fill={primary} />
                  </View>
                )}
              </View>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

export function BookRatingDetails({
  book,
}: {
  book: Pick<
    BookWithRelations,
    | "uuid"
    | "serverUuid"
    | "readerUsername"
    | "listenerRating"
    | "userBookRating"
    | "status"
  >
}) {
  const { serverUuid, readerUsername: username } = book
  const slot = getLibraryRatingSlot(book, !!serverUuid && !!username)
  if (!slot) return null
  if (slot.kind === "audible" || !serverUuid) {
    return <AudibleRating rating={slot.listenerRating} />
  }
  const audible =
    slot.listenerRating && formatAudibleRating(slot.listenerRating, true)

  return (
    <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
      <RatingStars
        key={JSON.stringify([serverUuid, username, book.uuid])}
        account={{ serverUuid, username }}
        bookUuid={book.uuid}
        rating={slot.kind === "personal" ? slot.rating : null}
      />
      {audible && (
        <Text
          className="text-muted-foreground text-xs"
          accessibilityLabel={audible.accessibilityLabel}
        >
          Audible {audible.text}
        </Text>
      )}
    </View>
  )
}
