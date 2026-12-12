import { useLocalSearchParams } from "expo-router"

import { BookDetails } from "@/components/BookDetails"
import type { UUID } from "@/uuid"

export default function BookDetailsScreen() {
  const { uuid } = useLocalSearchParams<{ uuid: UUID }>()
  return <BookDetails key={uuid} uuid={uuid} />
}
