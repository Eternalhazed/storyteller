import { useFocusEffect } from "expo-router"
import { useCallback, useEffect } from "react"
import { BackHandler, Platform } from "react-native"

import { passageSurfaceEntered } from "@/store/actions"
import { useAppDispatch, useAppSelector } from "@/store/appState"
import { getIsPlaying } from "@/store/selectors/bookshelfSelectors"
import {
  type PassageContext,
  passageSlice,
  samePassageContext,
} from "@/store/slices/passageSlice"

export function usePassageNavigation(context: PassageContext) {
  return useAppSelector((state) => {
    const navigation = state.passage.navigation
    return navigation && samePassageContext(navigation.context, context)
      ? navigation
      : null
  })
}

export function useClosePassageOnUnmount({
  bookUuid,
  format,
  surface,
}: PassageContext) {
  const dispatch = useAppDispatch()
  const navigation = usePassageNavigation({ bookUuid, format, surface })
  const isPlaying = useAppSelector(getIsPlaying)
  const previewing = !!(navigation?.preview || navigation?.detached)
  const returnToNarration =
    navigation?.detached ||
    navigation?.livePreview ||
    (format === "readaloud" && surface === "text" && isPlaying)
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android" || !previewing) return
      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => {
          dispatch(
            passageSlice.actions.command(
              { bookUuid, format, surface },
              returnToNarration ? "reveal-narration" : "return",
            ),
          )
          return true
        },
      )
      return () => subscription.remove()
    }, [bookUuid, dispatch, format, surface, previewing, returnToNarration]),
  )
  useFocusEffect(
    useCallback(() => {
      dispatch(passageSurfaceEntered({ bookUuid, format, surface }))
    }, [bookUuid, dispatch, format, surface]),
  )
  useEffect(
    () => () => {
      dispatch(
        passageSlice.actions.command({ bookUuid, format, surface }, "leave"),
      )
    },
    [bookUuid, dispatch, format, surface],
  )
}
