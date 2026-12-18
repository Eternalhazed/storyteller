import { getInfoAsync } from "expo-file-system/legacy"
import { Image } from "expo-image"
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleX,
  type LucideIcon,
  Maximize,
  Minus,
  Plus,
  X,
} from "lucide-react-native"
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react"
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Modal,
  ScrollView,
  StyleSheet,
  View,
  type ViewStyle,
  useWindowDimensions,
} from "react-native"
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from "react-native-gesture-handler"
import Animated, {
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated"

import { useAccountPreference } from "@/hooks/useAccountPreference"
import ReadiumModule, {
  type ScannedMap,
} from "@/modules/readium/src/ReadiumModule"
import { useGetBookQuery, useListServersQuery } from "@/store/localApi"
import {
  MapRequestError,
  antiqueFile,
  saveAntiqueMap,
  type MapAccount,
  type MapEdition,
  type MapPreference,
} from "@/store/persistence/antiqueMap"
import { type BookMap } from "@/store/persistence/bookMaps"
import { type UUID } from "@/uuid"

import {
  findMapLabels,
  fitMap,
  fitted,
  focusMapLabel,
  indexMapLabels,
  positionMap,
  zoomMap,
} from "./bookMap"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
import { Input } from "./ui/input"
import { Text } from "./ui/text"

function Tool({
  icon,
  label,
  onPress,
}: {
  icon: LucideIcon
  label: string
  onPress: () => void
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="min-h-12 min-w-12"
      accessibilityLabel={label}
      onPress={onPress}
    >
      <Icon as={icon} size={22} />
    </Button>
  )
}

export function BookMapViewer({
  bookUuid,
  maps,
  onClose,
}: {
  bookUuid: UUID
  maps: BookMap[]
  onClose: () => void
}) {
  const lastMap = useAccountPreference(`last-map:${bookUuid}`, 0)
  const page = maps[lastMap.value] ? lastMap.value : 0
  const map = maps[page]
  function turn(step: number) {
    Keyboard.dismiss()
    void lastMap
      .setValue(
        (current) =>
          ((maps[current] ? current : 0) + step + maps.length) % maps.length,
      )
      .catch(() =>
        Alert.alert("Couldn’t change maps", "Check your available storage."),
      )
  }
  // Tablets and landscape phones put the title, search and editions in one row.
  const wide = useWindowDimensions().width >= 720
  const merged = wide && !!map && lastMap.ready
  const lead = (
    <>
      <Tool icon={X} label="Close maps" onPress={onClose} />
      <View
        className={merged ? "max-w-56 min-w-0 shrink" : "min-w-0 flex-1"}
        accessibilityLiveRegion="polite"
      >
        {maps.length > 1 && (
          <Text className="text-muted-foreground text-xs">
            Map {page + 1} of {maps.length}
          </Text>
        )}
        <Text
          accessibilityRole="header"
          className="font-semibold"
          numberOfLines={1}
        >
          {map?.title ?? "No maps available"}
        </Text>
      </View>
    </>
  )
  const trail = maps.length > 1 && (
    <>
      <Tool icon={ChevronLeft} label="Previous map" onPress={() => turn(-1)} />
      <Tool icon={ChevronRight} label="Next map" onPress={() => turn(1)} />
    </>
  )
  return (
    <Modal
      visible
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <GestureHandlerRootView style={{ flex: 1 }}>
        <View className="bg-background pt-safe pb-safe px-safe-or-2 flex-1">
          {!merged && (
            <View className="flex-row items-center">
              {lead}
              {trail}
            </View>
          )}
          {map && lastMap.ready && (
            <MapPage
              key={map.uri}
              bookUuid={bookUuid}
              map={map}
              wide={wide}
              lead={lead}
              trail={trail}
            />
          )}
        </View>
      </GestureHandlerRootView>
    </Modal>
  )
}

// Native scans can't be interrupted. Skip superseded pages before decoding another bitmap.
let scanning = Promise.resolve()

const initialEdition: MapPreference = { edition: "Enhanced" }

function MapPage({
  map,
  bookUuid,
  wide,
  lead,
  trail,
}: {
  map: BookMap
  bookUuid: UUID
  wide: boolean
  lead: ReactNode
  trail: ReactNode
}) {
  const [scan, setScan] = useState<ScannedMap | null>()
  const { currentData: book } = useGetBookQuery({ uuid: bookUuid })
  const { currentData: servers } = useListServersQuery()
  const [fingerprint, setFingerprint] = useState<string>()
  const [creating, setCreating] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [lost, setLost] = useState<UUID>()
  const {
    value: saved,
    setValue: remember,
    ready,
  } = useAccountPreference(
    `book-map:${bookUuid}:${fingerprint ?? ""}`,
    initialEdition,
  )
  useEffect(() => {
    let active = true
    void getInfoAsync(map.uri, { md5: true })
      .then((info) => {
        if (!info.exists || !info.md5) throw new Error("Missing map")
        if (active) setFingerprint(info.md5)
      })
      .catch(() => {
        if (active)
          Alert.alert(
            "Couldn’t identify this map",
            "Reopen the book to save your choice.",
          )
      })
    return () => {
      active = false
    }
  }, [map.uri])
  const [imageFailed, setImageFailed] = useState(false)
  const [query, setQuery] = useState("")
  const [index, setIndex] = useState(0)
  const labels = useMemo(() => indexMapLabels(scan?.labels ?? []), [scan])
  const matches = useMemo(() => findMapLabels(labels, query), [labels, query])
  const match = matches[index]?.label
  const antique = useMemo(() => {
    if (!saved.file || saved.file === lost) return null
    const file = antiqueFile(bookUuid, saved.file)
    return file.exists ? file.uri : null
  }, [bookUuid, saved.file, lost])
  const [enhancedFailed, setEnhancedFailed] = useState(false)
  const enhanced = enhancedFailed ? null : map.enhancedUri
  const source = enhanced ?? map.uri
  const edition =
    saved.edition === "Antique" && antique
      ? "Antique"
      : saved.edition === "Enhanced" && enhanced
        ? "Enhanced"
        : "Original"
  const uri =
    edition === "Antique" && antique
      ? antique
      : edition === "Enhanced"
        ? source
        : map.uri

  function chooseEdition(next: MapEdition) {
    setChoosing(false)
    if (next !== "Antique" || antique) {
      void remember((previous) => ({ ...previous, edition: next })).catch(() =>
        Alert.alert("Couldn’t save your map choice", "Please try again."),
      )
      return
    }
    const accounts: MapAccount[] = []
    for (const server of servers ?? []) {
      if (!server.username || !book) continue
      if (
        book.serverUuid &&
        (server.uuid !== book.serverUuid ||
          server.username !== book.readerUsername)
      )
        continue
      accounts.push({ uuid: server.uuid, username: server.username })
    }
    if (accounts.length === 0) {
      Alert.alert(
        "Sign in to create an antique map",
        "Original and enhanced maps work offline. Connect a library in Settings to create an antique edition.",
      )
      return
    }
    if (accounts.length === 1 && accounts[0]) confirm(accounts[0])
    else setChoosing(true)
  }

  function confirm(account: MapAccount) {
    setChoosing(false)
    const server = servers?.find((s) => s.uuid === account.uuid)
    if (!server) return
    Alert.alert(
      "Create an antique edition?",
      `Send this map only through ${new URL(server.baseUrl).host} to an online image service. One generation may use paid credits. The original stays unchanged and the new edition is saved on this device.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Create map",
          onPress: () => {
            setCreating(true)
            void saveAntiqueMap(bookUuid, account, source, map.uri)
              .then((file) =>
                remember((previous) => ({
                  edition: previous === saved ? "Antique" : previous.edition,
                  file,
                })),
              )
              .catch((err: unknown) =>
                Alert.alert(
                  "Couldn’t save the antique map",
                  err instanceof MapRequestError
                    ? err.message
                    : "Check your connection and available storage. Your original is unchanged.",
                ),
              )
              .finally(() => setCreating(false))
          },
        },
      ],
    )
  }

  useEffect(() => {
    if (scan !== undefined) return
    let active = true
    scanning = scanning.then(async () => {
      if (!active) return
      try {
        const result = await ReadiumModule.scanBookMap(source)
        if (active) setScan(result)
      } catch {
        if (active) setScan(null)
      }
    })
    return () => {
      active = false
    }
  }, [source, scan])

  function search(value: string) {
    setQuery(value)
    setIndex(0)
  }
  function select(step: number) {
    Keyboard.dismiss()
    setIndex((current) => (current + step + matches.length) % matches.length)
  }

  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const frame = useMemo(() => fitMap(viewport, map), [viewport, map])
  const pose = useSharedValue(fitted)
  useLayoutEffect(() => {
    pose.set(match ? focusMapLabel(frame, match) : fitted)
  }, [frame, match, pose])

  const gesture = useMemo(
    () =>
      Gesture.Simultaneous(
        Gesture.Pan()
          .averageTouches(true)
          .onChange(({ changeX, changeY }) => {
            "worklet"
            const { scale, x, y } = pose.get()
            pose.set(positionMap(frame, scale, x + changeX, y + changeY))
          }),
        Gesture.Pinch().onChange(({ scaleChange, focalX, focalY }) => {
          "worklet"
          pose.set(
            zoomMap(
              frame,
              pose.get(),
              scaleChange,
              focalX - frame.width / 2,
              focalY - frame.height / 2,
            ),
          )
        }),
      ),
    [frame, pose],
  )
  const transform = useAnimatedStyle((): ViewStyle => {
    const { x, y, scale } = pose.get()
    return { transform: [{ translateX: x }, { translateY: y }, { scale }] }
  })
  // Draw outside the scaled image so the outline stays thin at every zoom level.
  const outline = useAnimatedStyle((): ViewStyle => {
    if (!match) return {}
    const { x, y, scale } = pose.get()
    const w = frame.imageWidth * scale
    const h = frame.imageHeight * scale
    return {
      left: frame.width / 2 + x + (match.x - 0.5) * w - 6,
      top: frame.height / 2 + y + (match.y - 0.5) * h - 6,
      width: match.width * w + 12,
      height: match.height * h + 12,
    }
  })

  const searchBar = scan && labels.length > 0 && (
    <View className="min-w-0 flex-1 flex-row items-center gap-1">
      <Input
        accessibilityLabel="Find a label on this map"
        placeholder="Find a label"
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        onSubmitEditing={Keyboard.dismiss}
        className="min-w-0 flex-1"
        maxLength={128}
        value={query}
        onChangeText={search}
      />
      {!!query.trim() && (
        <Text
          className="text-muted-foreground shrink-0 text-sm"
          numberOfLines={1}
          accessibilityLiveRegion="polite"
        >
          {match ? `${index + 1} of ${matches.length}` : "No match"}
        </Text>
      )}
      {!!query && (
        <Tool
          icon={CircleX}
          label="Clear search"
          onPress={() => {
            Keyboard.dismiss()
            search("")
            pose.set(fitted)
          }}
        />
      )}
      {matches.length > 1 && (
        <>
          <Tool
            icon={ChevronUp}
            label="Previous match"
            onPress={() => select(-1)}
          />
          <Tool
            icon={ChevronDown}
            label="Next match"
            onPress={() => select(1)}
          />
        </>
      )}
    </View>
  )
  const editions = (
    <View className="flex-row items-center justify-center gap-1">
      {(["Original", "Enhanced", "Antique"] as const).map((name) =>
        name === "Enhanced" && !enhanced ? null : (
          <Button
            key={name}
            variant={name === edition ? "default" : "outline"}
            className="min-h-12 shrink px-3"
            accessibilityLabel={`${name} map`}
            accessibilityState={{ selected: edition === name }}
            disabled={
              !ready || !fingerprint || (name === "Antique" && creating)
            }
            onPress={() => chooseEdition(name)}
          >
            {name === "Antique" && creating ? (
              <ActivityIndicator accessibilityLabel="Creating antique map" />
            ) : (
              <Text>{name}</Text>
            )}
          </Button>
        ),
      )}
    </View>
  )

  return (
    <>
      {wide ? (
        <View className="min-h-12 flex-row items-center gap-2 pb-1">
          {lead}
          {searchBar || <View className="flex-1" />}
          {editions}
          {trail}
        </View>
      ) : (
        searchBar && (
          <View className="min-h-12 flex-row items-center pb-1">
            {searchBar}
          </View>
        )
      )}
      <GestureDetector gesture={gesture}>
        <View
          className="bg-muted flex-1 items-center justify-center overflow-hidden"
          onLayout={({
            nativeEvent: {
              layout: { width, height },
            },
          }) => {
            setViewport((size) =>
              size.width === width && size.height === height
                ? size
                : { width, height },
            )
          }}
          accessible={!imageFailed || edition !== "Original"}
          accessibilityRole="image"
          accessibilityLabel={map.title}
          accessibilityActions={[
            { name: "left", label: "Pan left" },
            { name: "right", label: "Pan right" },
            { name: "up", label: "Pan up" },
            { name: "down", label: "Pan down" },
          ]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            const { x, y, scale } = pose.get()
            const dx =
              actionName === "left" ? 1 : actionName === "right" ? -1 : 0
            const dy = actionName === "up" ? 1 : actionName === "down" ? -1 : 0
            pose.set(
              positionMap(
                frame,
                scale,
                x + (dx * frame.width) / 2,
                y + (dy * frame.height) / 2,
              ),
            )
          }}
        >
          {imageFailed && edition === "Original" ? (
            <>
              <Text>Couldn’t open original map.</Text>
              <Button variant="outline" onPress={() => setImageFailed(false)}>
                <Text>Retry</Text>
              </Button>
            </>
          ) : (
            <>
              <Animated.View
                style={[
                  { width: frame.imageWidth, height: frame.imageHeight },
                  transform,
                ]}
              >
                <Image
                  key={uri}
                  source={uri}
                  style={StyleSheet.absoluteFill}
                  contentFit="fill"
                  allowDownscaling={false}
                  cachePolicy="none"
                  onError={() => {
                    if (edition === "Antique") {
                      setLost(saved.file)
                      Alert.alert(
                        "Couldn’t open this edition",
                        "The original is still available.",
                      )
                    } else if (edition === "Enhanced") {
                      search("")
                      setEnhancedFailed(true)
                      setScan(undefined)
                    } else {
                      setImageFailed(true)
                    }
                  }}
                />
              </Animated.View>
              {match && (
                <Animated.View
                  pointerEvents="none"
                  className="absolute rounded-md border-[3px] border-red-600"
                  style={outline}
                >
                  <View className="flex-1 rounded-sm border border-white" />
                </Animated.View>
              )}
              {scan !== undefined && scan !== null ? null : (
                <View
                  className="bg-background/90 border-border absolute top-2 flex-row items-center gap-2 self-center rounded-full border px-3"
                  accessibilityLiveRegion="polite"
                >
                  {scan === undefined ? (
                    <>
                      <ActivityIndicator size="small" />
                      <Text className="py-2 text-sm">Reading labels…</Text>
                    </>
                  ) : (
                    <>
                      <Text className="text-sm">Couldn’t read labels.</Text>
                      <Button
                        variant="ghost"
                        className="min-h-12 px-2"
                        onPress={() => setScan(undefined)}
                      >
                        <Text>Retry</Text>
                      </Button>
                    </>
                  )}
                </View>
              )}
              <View className="bg-background/90 border-border absolute right-2 bottom-2 rounded-full border">
                <Tool
                  icon={Plus}
                  label="Zoom in"
                  onPress={() => pose.set(zoomMap(frame, pose.get(), 2))}
                />
                <Tool
                  icon={Maximize}
                  label="Fit map"
                  onPress={() => pose.set(fitted)}
                />
                <Tool
                  icon={Minus}
                  label="Zoom out"
                  onPress={() => pose.set(zoomMap(frame, pose.get(), 0.5))}
                />
              </View>
            </>
          )}
        </View>
      </GestureDetector>
      {choosing && (
        <View className="max-h-40">
          <Text className="font-semibold">Choose a library for this map</Text>
          <ScrollView>
            {servers?.map(
              ({ uuid, username, name, baseUrl }) =>
                username && (
                  <Button
                    key={uuid}
                    variant="ghost"
                    className="min-h-12"
                    onPress={() => confirm({ uuid, username })}
                  >
                    <Text>
                      {username} · {name || new URL(baseUrl).host}
                    </Text>
                  </Button>
                ),
            )}
          </ScrollView>
          <Button variant="ghost" onPress={() => setChoosing(false)}>
            <Text>Cancel</Text>
          </Button>
        </View>
      )}
      {!wide && <View className="pt-1 pb-1">{editions}</View>}
    </>
  )
}
