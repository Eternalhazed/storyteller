import { Check, ChevronRight } from "lucide-react-native"
import { useMemo, useState } from "react"
import { FlatList, Modal, Pressable, ScrollView, View } from "react-native"

import type { BookWithRelations as Book } from "@/database/books"
import { useServerShelves } from "@/hooks/useServerShelves"
import { cn } from "@/lib/utils"
import {
  formats,
  initialFilter,
  type LibraryFilter,
  searchKey,
  seriesFilters,
  sorts,
} from "@/store/library"

import { DOWNLOAD_FORMAT_LABEL } from "./bookDownloadState"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Input } from "./ui/input"
import { Text } from "./ui/text"

const directoryNames = {
  author: "Authors",
  narrator: "Narrators",
  collection: "Collections",
  tag: "Tags",
  shelf: "Server shelves",
}
export type Directory = keyof typeof directoryNames
const directories = Object.keys(directoryNames) as Directory[]
const filterLabels = {
  status: "Reading status",
  format: "Format",
  series: "Series",
  downloaded: "Downloaded",
  shortlisted: "Shortlist",
  xray: "X-Ray on device",
  maxHours: "Listening time",
  myRating: "My rating",
  listenerRating: "Listener rating",
  query: "Search",
  ...directoryNames,
}

export function activeFilters(filter: LibraryFilter) {
  return (Object.keys(filterLabels) as (keyof typeof filterLabels)[]).filter(
    (key) => key !== "query" && filter[key] !== initialFilter[key],
  )
}

function choiceLabel(
  filter: LibraryFilter,
  key: keyof typeof filterLabels,
  labels: Map<string, string>,
) {
  switch (key) {
    case "downloaded":
    case "shortlisted":
    case "xray":
      return filterLabels[key]
    case "format":
      return filter.format === "all"
        ? "All"
        : DOWNLOAD_FORMAT_LABEL[filter.format]
    case "shelf":
    case "collection":
      return labels.get(filter[key]) ?? filterLabels[key]
    case "maxHours":
      return `Under ${filter.maxHours}h`
    case "myRating":
    case "listenerRating":
      return `${filterLabels[key]} ${filter[key]}+`
    default:
      return filter[key]
  }
}

export function useDirectory(books: readonly Book[]) {
  const shelves = useServerShelves()
  return useMemo(() => {
    const lists = {
      author: new Map<string, string>(),
      narrator: new Map<string, string>(),
      collection: new Map<string, string>(),
      tag: new Map<string, string>(),
      shelf: new Map<string, string>(),
    }
    const statuses = new Set(["All", "To read", "Reading", "Paused", "Read"])
    for (const book of books) {
      if (book.status?.name) statuses.add(book.status.name)
      for (const { name } of book.authors) lists.author.set(name, name)
      for (const { name } of book.narrators) lists.narrator.set(name, name)
      for (const { uuid, name } of book.collections)
        lists.collection.set(uuid, name)
      for (const { name } of book.tags) lists.tag.set(name, name)
    }
    for (const { uuid, name } of shelves) lists.shelf.set(uuid, name)
    return {
      lists,
      statuses: Array.from(statuses),
      labels: new Map([...lists.shelf, ...lists.collection]),
    }
  }, [books, shelves])
}

type DirectoryData = {
  lists: Record<Directory, Map<string, string>>
  statuses: string[]
  labels: Map<string, string>
}
export function FilterSummary({
  filter,
  directory,
  change,
}: {
  filter: LibraryFilter
  directory: DirectoryData
  change: (next: LibraryFilter) => void
}) {
  const keys = activeFilters(filter)
  if (!keys.length) return null
  return (
    <ScrollView
      horizontal
      className="grow-0"
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="gap-2 items-center"
    >
      {keys.map((key) => {
        const label = choiceLabel(filter, key, directory.labels)
        return (
          <Button
            variant="secondary"
            key={key}
            accessibilityLabel={`Remove ${label} filter`}
            onPress={() => change({ ...filter, [key]: initialFilter[key] })}
          >
            <Text>{label} ×</Text>
          </Button>
        )
      })}
      {keys.length > 1 && (
        <Button
          variant="ghost"
          onPress={() =>
            change({ ...initialFilter, sort: filter.sort, query: filter.query })
          }
        >
          <Text>Clear filters</Text>
        </Button>
      )}
    </ScrollView>
  )
}

function Choices<T extends string | number>({
  label,
  options,
  value,
  change,
  display = String,
}: {
  label: string
  options: readonly T[]
  value: T
  change: (value: T) => void
  display?: (item: T) => string
}) {
  return (
    <View className="gap-2">
      <Text className="font-semibold">{label}</Text>
      <View className="flex-row flex-wrap gap-2">
        {options.map((item) => (
          <Button
            key={item}
            variant={value === item ? "default" : "outline"}
            accessibilityLabel={`${label}: ${display(item)}`}
            accessibilityState={{ selected: value === item }}
            onPress={() => change(item)}
          >
            <Text>{display(item)}</Text>
          </Button>
        ))}
      </View>
    </View>
  )
}

export function LibraryFilters({
  filter,
  directory,
  initialDirectory,
  apply,
  close,
}: {
  filter: LibraryFilter
  directory: DirectoryData
  initialDirectory: Directory | null
  apply: (value: LibraryFilter) => void
  close: () => void
}) {
  const [draft, setDraft] = useState(filter)
  const [field, setField] = useState(initialDirectory)
  const [query, setQuery] = useState("")
  const options = useMemo(() => {
    if (!field) return []
    const key = searchKey(query)
    return Array.from(directory.lists[field])
      .filter(([, name]) => !key || searchKey(name).includes(key))
      .sort((a, b) => a[1].localeCompare(b[1]))
  }, [field, query, directory])
  function back() {
    if (field && !initialDirectory) setField(null)
    else close()
  }
  return (
    <Modal visible animationType="slide" onRequestClose={back}>
      <View className="bg-background pt-safe pb-safe flex-1">
        <View className="px-safe-or-4 mx-auto w-full max-w-2xl flex-1">
          <View className="flex-row items-center justify-between py-2">
            <Text variant="h3">
              {field ? directoryNames[field] : "Filters"}
            </Text>
            <Button variant="ghost" onPress={back}>
              <Text>{field && !initialDirectory ? "Back" : "Cancel"}</Text>
            </Button>
          </View>
          {field ? (
            <>
              <Input
                value={query}
                onChangeText={setQuery}
                placeholder={`Find ${directoryNames[field].toLowerCase()}`}
                accessibilityLabel={`Find ${directoryNames[field].toLowerCase()}`}
              />
              <FlatList
                data={options}
                keyboardShouldPersistTaps="handled"
                keyExtractor={([key]) => key}
                ListEmptyComponent={
                  <Text className="text-muted-foreground py-4">
                    No matching {directoryNames[field].toLowerCase()}.
                  </Text>
                }
                renderItem={({ item: [key, name] }) => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: draft[field] === key }}
                    className="border-border active:bg-secondary min-h-12 flex-row items-center justify-between gap-2 border-b py-2"
                    onPress={() => {
                      const next = {
                        ...draft,
                        [field]: draft[field] === key ? "" : key,
                      }
                      if (initialDirectory) apply(next)
                      else {
                        setDraft(next)
                        setField(null)
                      }
                    }}
                  >
                    <Text className="flex-1">{name}</Text>
                    {draft[field] === key && <Icon as={Check} size={20} />}
                  </Pressable>
                )}
              />
            </>
          ) : (
            <>
              <ScrollView contentContainerClassName="gap-5 pb-5">
                <View className="flex-row flex-wrap gap-2">
                  {(["downloaded", "shortlisted", "xray"] as const).map(
                    (key) => (
                      <Button
                        key={key}
                        variant={draft[key] ? "default" : "outline"}
                        accessibilityState={{ selected: draft[key] }}
                        onPress={() =>
                          setDraft({ ...draft, [key]: !draft[key] })
                        }
                      >
                        <Text>{filterLabels[key]}</Text>
                      </Button>
                    ),
                  )}
                </View>
                <Choices
                  label="Reading status"
                  options={directory.statuses}
                  value={draft.status}
                  change={(status) => setDraft({ ...draft, status })}
                />
                <Choices
                  label="Format"
                  options={["all", ...formats] as const}
                  value={draft.format}
                  display={(value) =>
                    value === "all" ? "All" : DOWNLOAD_FORMAT_LABEL[value]
                  }
                  change={(format) => setDraft({ ...draft, format })}
                />
                <Choices
                  label="Series"
                  options={seriesFilters}
                  value={draft.series}
                  change={(series) => setDraft({ ...draft, series })}
                />
                <View>
                  {directories.map((key) => (
                    <Pressable
                      key={key}
                      accessibilityRole="button"
                      disabled={!directory.lists[key].size && !draft[key]}
                      className={cn(
                        "border-border min-h-12 flex-row items-center gap-2 border-b py-2",
                        !directory.lists[key].size && "opacity-50",
                      )}
                      onPress={() => {
                        setQuery("")
                        setField(key)
                      }}
                    >
                      <Text className="font-semibold">
                        {directoryNames[key]}
                      </Text>
                      <Text
                        className="text-muted-foreground flex-1 text-right"
                        numberOfLines={1}
                      >
                        {directory.lists[key].get(draft[key]) ?? "All"}
                      </Text>
                      <Icon as={ChevronRight} size={18} />
                    </Pressable>
                  ))}
                </View>
                <Choices
                  label="Listening time"
                  options={[0, 5, 10, 15, 20, 30]}
                  display={(n) => (n ? `Under ${n}h` : "Any")}
                  value={draft.maxHours}
                  change={(maxHours) => setDraft({ ...draft, maxHours })}
                />
                <Choices
                  label="My rating"
                  options={[0, 3, 4, 4.5, 5]}
                  display={(n) => (n ? `${n}+` : "Any")}
                  value={draft.myRating}
                  change={(myRating) => setDraft({ ...draft, myRating })}
                />
                <Choices
                  label="Listener rating"
                  options={[0, 3, 4, 4.5, 4.8]}
                  display={(n) => (n ? `${n}+` : "Any")}
                  value={draft.listenerRating}
                  change={(listenerRating) =>
                    setDraft({ ...draft, listenerRating })
                  }
                />
                <Choices
                  label="Sort by"
                  options={sorts}
                  value={draft.sort}
                  change={(sort) => setDraft({ ...draft, sort })}
                />
              </ScrollView>
              <View className="border-border flex-row items-center gap-4 border-t py-3">
                <Button
                  variant="ghost"
                  onPress={() =>
                    setDraft({ ...initialFilter, query: filter.query })
                  }
                >
                  <Text>Reset</Text>
                </Button>
                <Button className="flex-1" onPress={() => apply(draft)}>
                  <Text>Show books</Text>
                </Button>
              </View>
            </>
          )}
        </View>
      </View>
    </Modal>
  )
}
