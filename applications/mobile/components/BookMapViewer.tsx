import { Image } from "expo-image"
import {
  ChevronLeft,
  ChevronRight,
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
  useSyncExternalStore,
} from "react"
import {
  ActivityIndicator,
  Alert,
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
import { useGetBookQuery, useListServersQuery } from "@/store/localApi"
import {
  MapRequestError,
  antiqueFile,
  creatingAntique,
  inspectEnhancement,
  mapSource,
  saveAntiqueMap,
  subscribeAntiques,
  type MapAccount,
  type MapEdition,
  type MapPreference,
  type MapSource,
} from "@/store/persistence/antiqueMap"
import { type BookMap } from "@/store/persistence/bookMaps"
import { activeAccountsKey } from "@/store/readingPersonalization"
import { type UUID } from "@/uuid"

import {
  addAntique,
  canRegenerate,
  fitMap,
  fitted,
  positionMap,
  savedAntiques,
  zoomMap,
} from "./bookMap"
import { ButtonGroup, ButtonGroupButton } from "./ui/ButtonGroup"
import { Button } from "./ui/button"
import { Icon } from "./ui/icon"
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
    void lastMap
      .setValue(
        (current) =>
          ((maps[current] ? current : 0) + step + maps.length) % maps.length,
      )
      .catch(() =>
        Alert.alert("Couldn’t change maps", "Check your available storage."),
      )
  }
  const navigation = (
    <View className="min-w-0 flex-row items-center">
      <Tool icon={X} label="Close maps" onPress={onClose} />
      <View className="min-w-0 flex-1" accessibilityLiveRegion="polite">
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
      {maps.length > 1 && (
        <>
          <Tool
            icon={ChevronLeft}
            label="Previous map"
            onPress={() => turn(-1)}
          />
          <Tool icon={ChevronRight} label="Next map" onPress={() => turn(1)} />
        </>
      )}
    </View>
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
          {map && lastMap.ready ? (
            <MapPage
              key={JSON.stringify([bookUuid, map.uri, map.enhancedUri])}
              bookUuid={bookUuid}
              map={map}
              navigation={navigation}
            />
          ) : (
            navigation
          )}
        </View>
      </GestureHandlerRootView>
    </Modal>
  )
}

const initialEdition: MapPreference = { edition: "Enhanced" }

function MapPage({
  map,
  bookUuid,
  navigation,
}: {
  map: BookMap
  bookUuid: UUID
  navigation: ReactNode
}) {
  const { width, fontScale } = useWindowDimensions()
  const wide = width >= 720 * Math.max(fontScale, 1)
  const { currentData: book } = useGetBookQuery({ uuid: bookUuid })
  const { currentData: servers } = useListServersQuery()
  const [original, setOriginal] = useState<MapSource>()
  const [enhancement, setEnhancement] = useState<
    MapSource | { error: string }
  >()
  const [attempt, setAttempt] = useState(0)
  const [choosing, setChoosing] = useState(false)
  const [lost, setLost] = useState<UUID[]>([])
  const preference = `book-map:${bookUuid}:${original?.fingerprint ?? ""}`
  const {
    value: saved,
    setValue: remember,
    ready,
  } = useAccountPreference(preference, initialEdition)
  useEffect(() => {
    let active = true
    void mapSource(map.uri)
      .then((info) => {
        if (active) setOriginal(info)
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
  useEffect(() => {
    if (!map.enhancedUri) return
    let active = true
    void inspectEnhancement(map.enhancedUri).then((result) => {
      if (active) setEnhancement(result)
    })
    return () => {
      active = false
    }
  }, [map.enhancedUri, attempt])

  const [imageFailed, setImageFailed] = useState(false)
  const [enhancedFailed, setEnhancedFailed] = useState(false)
  const enhanced = enhancedFailed ? null : map.enhancedUri
  const enhancedSource =
    enhanced &&
    enhancement &&
    "canUpload" in enhancement &&
    enhancement.canUpload
      ? enhancement
      : undefined
  const source = enhancedSource ?? original
  const requestKey = JSON.stringify([
    servers && activeAccountsKey(servers),
    preference,
    source?.fingerprint,
  ])
  const creating = useSyncExternalStore(subscribeAntiques, () =>
    creatingAntique(requestKey),
  )
  const antiques = useMemo(
    () =>
      savedAntiques(saved).flatMap((entry) => {
        if (lost.includes(entry.file)) return []
        const file = antiqueFile(bookUuid, entry.file)
        return file.exists ? [{ ...entry, uri: file.uri }] : []
      }),
    [bookUuid, saved, lost],
  )
  const antique =
    antiques.find((entry) => entry.file === saved.file) ?? antiques.at(-1)
  const regenerate = canRegenerate(antiques, enhancedSource?.fingerprint)
  const edition =
    saved.edition === "Antique" && antique
      ? "Antique"
      : saved.edition === "Enhanced" && enhanced
        ? "Enhanced"
        : "Original"
  const uri =
    edition === "Antique" && antique
      ? antique.uri
      : edition === "Enhanced" && enhanced
        ? enhanced
        : map.uri

  function chooseEdition(next: MapEdition, file = antique?.file) {
    setChoosing(false)
    if (next === "Antique" && !file) {
      create()
      return
    }
    void remember((previous) => ({
      ...previous,
      edition: next,
      ...(next === "Antique" && file && { file }),
    })).catch(() =>
      Alert.alert("Couldn’t save your map choice", "Please try again."),
    )
  }

  const accounts = (servers ?? []).flatMap(
    ({ uuid, username, baseUrl, name }) => {
      if (
        !username ||
        !book ||
        (book.serverUuid &&
          (uuid !== book.serverUuid || username !== book.readerUsername))
      )
        return []
      return [{ uuid, username, baseUrl, name }]
    },
  )

  function create() {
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
    if (!source || creating) return
    const from = enhancedSource ? "Enhanced" : "Original"
    Alert.alert(
      regenerate ? "Regenerate Antique?" : "Create an antique edition?",
      `Send only the ${from} map through ${new URL(account.baseUrl).host} to an online image service. This may use paid credits. ${regenerate ? "You can still view your previous Antique editions." : "The original stays unchanged."} The new edition is saved on this device.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: regenerate ? "Regenerate" : "Create map",
          onPress: () => {
            void saveAntiqueMap(
              requestKey,
              bookUuid,
              account,
              source.uri,
              async (file) => {
                let added = false
                await remember((previous) => {
                  const next = addAntique(
                    previous,
                    saved,
                    { file, source: source.fingerprint },
                    (entry) =>
                      !lost.includes(entry.file) &&
                      antiqueFile(bookUuid, entry.file).exists,
                  )
                  added = next !== previous
                  return next
                })
                return added
              },
            ).catch((err: unknown) =>
              Alert.alert(
                "Couldn’t save the antique map",
                err instanceof MapRequestError
                  ? err.message
                  : "Check your connection and available storage. Your original is unchanged.",
              ),
            )
          },
        },
      ],
    )
  }

  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const frame = useMemo(() => fitMap(viewport, map), [viewport, map])
  const pose = useSharedValue(fitted)
  useLayoutEffect(() => {
    pose.set(fitted)
  }, [frame, pose])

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
  const names: MapEdition[] = enhanced
    ? ["Original", "Enhanced", "Antique"]
    : ["Original", "Antique"]
  const index = antique ? antiques.indexOf(antique) : -1
  const busy = creating || (!!enhanced && enhancement === undefined)

  return (
    <>
      <View className={wide ? "flex-row items-center gap-3 pb-1" : "pb-1"}>
        <View className={wide ? "min-w-0 flex-1" : ""}>{navigation}</View>
        <ButtonGroup
          className={
            wide
              ? "bg-muted flex-[1.5] rounded-xl p-1"
              : "bg-muted rounded-xl p-1"
          }
          value={edition}
          onChange={chooseEdition}
        >
          {names.map((name) => {
            const needsCreation = name === "Antique" && !antique
            const label = needsCreation ? "Create Antique" : name
            return (
              <ButtonGroupButton
                key={name}
                size="flex"
                value={name}
                className="min-h-12 min-w-0 flex-1 px-1"
                accessibilityLabel={needsCreation ? label : `${name} map`}
                disabled={!ready || !original || (needsCreation && busy)}
              >
                {needsCreation && creating ? (
                  <ActivityIndicator accessibilityLabel="Creating antique map" />
                ) : (
                  <Text className="shrink text-center">{label}</Text>
                )}
              </ButtonGroupButton>
            )
          })}
        </ButtonGroup>
      </View>
      {enhanced && enhancement && "error" in enhancement && (
        <View className="flex-row items-center gap-2">
          <Text className="flex-1" accessibilityLiveRegion="polite">
            {enhancement.error}
          </Text>
          <Button
            variant="outline"
            className="min-h-12"
            onPress={() => {
              setEnhancement(undefined)
              setAttempt((value) => value + 1)
            }}
          >
            <Text>Retry</Text>
          </Button>
        </View>
      )}
      {(antiques.length > 1 || regenerate) && (
        <View className="flex-row flex-wrap items-center justify-center gap-1">
          {antiques.length > 1 && (
            <View className="flex-row items-center">
              <Tool
                icon={ChevronLeft}
                label="Previous antique edition"
                onPress={() =>
                  chooseEdition("Antique", antiques.at(index - 1)?.file)
                }
              />
              <Text accessibilityLiveRegion="polite">
                Antique {index + 1} of {antiques.length}
              </Text>
              <Tool
                icon={ChevronRight}
                label="Next antique edition"
                onPress={() =>
                  chooseEdition(
                    "Antique",
                    antiques[(index + 1) % antiques.length]?.file,
                  )
                }
              />
            </View>
          )}
          {regenerate && (
            <Button
              variant="ghost"
              size="flex"
              className="min-h-12"
              disabled={busy}
              onPress={create}
            >
              {creating ? (
                <ActivityIndicator accessibilityLabel="Regenerating antique map" />
              ) : (
                <Text>Regenerate Antique</Text>
              )}
            </Button>
          )}
        </View>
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
          accessibilityHint="Pinch to zoom. Drag to explore."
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
                    if (edition === "Antique" && antique) {
                      setLost((previous) => [...previous, antique.file])
                      Alert.alert(
                        "Couldn’t open this edition",
                        "The original is still available.",
                      )
                    } else if (edition === "Enhanced") {
                      setEnhancedFailed(true)
                    } else {
                      setImageFailed(true)
                    }
                  }}
                />
              </Animated.View>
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
            {accounts.map((account) => (
              <Button
                key={account.uuid}
                variant="ghost"
                className="min-h-12"
                onPress={() => confirm(account)}
              >
                <Text>
                  {account.username} ·{" "}
                  {account.name || new URL(account.baseUrl).host}
                </Text>
              </Button>
            ))}
          </ScrollView>
          <Button variant="ghost" onPress={() => setChoosing(false)}>
            <Text>Cancel</Text>
          </Button>
        </View>
      )}
    </>
  )
}
