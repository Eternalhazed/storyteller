import { View } from "react-native"

import { type UUID } from "@/uuid"

import { Button } from "./ui/button"
import { Text } from "./ui/text"

export function RequestShelfChoices({
  collections,
  disabled,
  saving,
  onChoose,
}: {
  collections: readonly { uuid: UUID; name: string }[]
  disabled: boolean
  saving: boolean
  onChoose: (collection: UUID) => void
}) {
  return (
    <View className="border-border bg-card gap-3 rounded-lg border p-4">
      <Text className="font-semibold">Choose a shelf for requested books</Text>
      {collections.map(({ uuid, name }) => (
        <Button
          key={uuid}
          variant="outline"
          size="flex"
          disabled={disabled}
          onPress={() => onChoose(uuid)}
        >
          <Text>{name}</Text>
        </Button>
      ))}
      {!collections.length && (
        <Text className="text-muted-foreground">
          Requested books go on a shelf only you can see, and this account
          doesn’t have one yet. Ask whoever runs this server to add a collection
          shared only with you; it will show up here.
        </Text>
      )}
      {saving && <Text className="text-muted-foreground">Saving shelf…</Text>}
    </View>
  )
}
