import { useMemo } from "react"

import { searchLibrary } from "@/store/library"
import { useListBooksQuery } from "@/store/localApi"

export function useBookSearch(query: string) {
  const { currentData: books } = useListBooksQuery()
  return useMemo(
    () => (books ? searchLibrary(books, query) : []),
    [books, query],
  )
}
