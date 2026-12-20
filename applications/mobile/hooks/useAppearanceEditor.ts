import { useCallback, useEffect, useRef } from "react"
import { Alert, AppState } from "react-native"

import {
  type Appearance,
  appearance,
  overridesFor,
} from "@/components/readingAppearance"
import { type AppearanceEdit } from "@/database/preferences"
import { useAppDispatch } from "@/store/appState"
import { localApi, useSaveAppearanceMutation } from "@/store/localApi"
import { type UUID } from "@/uuid"

// Preview in the reader immediately. A drag is one durable edit, even if the
// sheet is dismissed or the application backgrounds before the idle timeout.
export function useAppearanceEditor(bookUuid?: UUID) {
  const dispatch = useAppDispatch()
  const [save, status] = useSaveAppearanceMutation()
  const pending = useRef<AppearanceEdit | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const revision = useRef(0)
  const flush = useCallback(() => {
    clearTimeout(timer.current)
    const edit = pending.current
    if (!edit) return
    pending.current = null
    const savedRevision = revision.current
    void save(edit)
      .unwrap()
      .catch(() => {
        Alert.alert(
          "Couldn’t save reading appearance",
          "Check device storage and try again.",
        )
        if (revision.current !== savedRevision) return
        const options = { forceRefetch: true, subscribe: false }
        if (edit.bookUuid) {
          void dispatch(
            localApi.endpoints.getBookPreferences.initiate(
              { uuid: edit.bookUuid },
              options,
            ),
          )
        } else {
          void dispatch(
            localApi.endpoints.getGlobalPreferences.initiate(
              undefined,
              options,
            ),
          )
        }
      })
  }, [dispatch, save])
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") flush()
    })
    return () => {
      sub.remove()
      flush()
    }
  }, [bookUuid, flush])

  function change(update: (current: Appearance) => Appearance) {
    const defaults = dispatch(
      (_, state) =>
        localApi.endpoints.getGlobalPreferences.select()(state()).data,
    )
    const book = bookUuid
      ? dispatch(
          (_, state) =>
            localApi.endpoints.getBookPreferences.select({ uuid: bookUuid })(
              state(),
            ).data,
        )
      : undefined
    if (!defaults || (bookUuid && !book)) return
    const next = update(appearance(defaults, book))
    clearTimeout(timer.current)
    revision.current++
    if (bookUuid) {
      const values = overridesFor(next, appearance(defaults))
      dispatch(
        localApi.util.updateQueryData(
          "getBookPreferences",
          { uuid: bookUuid },
          (draft) => {
            delete draft.readaloudColor
            delete draft.readaloudDecoratorStyle
            Object.assign(draft, values)
          },
        ),
      )
      pending.current = { bookUuid, values }
    } else {
      dispatch(
        localApi.util.updateQueryData(
          "getGlobalPreferences",
          undefined,
          (draft) => {
            Object.assign(draft, next)
          },
        ),
      )
      pending.current = { values: next }
    }
    timer.current = setTimeout(flush, 240)
  }
  function promote(values: Appearance) {
    flush()
    // Never diff a book against defaults that might not reach storage.
    void save({ values })
      .unwrap()
      .then(() => {
        dispatch(
          localApi.util.updateQueryData(
            "getGlobalPreferences",
            undefined,
            (draft) => {
              Object.assign(draft, values)
            },
          ),
        )
      })
      .catch(() =>
        Alert.alert(
          "Couldn’t save defaults",
          "Your previous defaults are unchanged.",
        ),
      )
  }
  return { change, promote, saving: status.isLoading }
}
