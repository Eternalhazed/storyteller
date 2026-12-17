import {
  configureStore,
  createListenerMiddleware,
  createAction,
} from "@reduxjs/toolkit"
import { expect, it, vi } from "vitest"

import {
  defaultPreferences,
  type Preferences,
} from "@/database/preferencesTypes"

const themes = vi.hoisted(() => ({
  setTheme: vi.fn(),
  updateCSSVariables: vi.fn(),
}))
vi.mock("uniwind", () => ({ Uniwind: themes }))
vi.mock("@/store/localApi", () => ({
  localApi: {
    endpoints: {
      getGlobalPreferences: {
        select:
          () => (state: { localApi: { queries: { data?: Preferences } } }) =>
            state.localApi.queries,
      },
    },
  },
}))

it("loads both system palettes, including edits to an inactive theme and a failed save rollback", async () => {
  const listener = createListenerMiddleware()
  vi.doMock("./listenerMiddleware", () => ({
    startAppListening: listener.startListening,
  }))
  // Register the side-effect listener only after this test's store is bound.
  await import("./themeListener")
  const update = createAction<Preferences>("update")
  const store = configureStore({
    reducer: {
      localApi: (state = { queries: {} }, action) =>
        update.match(action) ? { queries: { data: action.payload } } : state,
    },
    middleware: (defaults) => defaults().prepend(listener.middleware),
  })
  const apply = (payload: Preferences) => store.dispatch(update(payload))
  const day = defaultPreferences.colorThemes.find((t) => t.name === "Day")!
  const night = defaultPreferences.colorThemes.find((t) => t.name === "Night")!
  const sepia = defaultPreferences.colorThemes.find((t) => t.name === "Sepia")!
  apply(defaultPreferences)
  expect(themes.setTheme).toHaveBeenCalledWith("system")
  expect(themes.updateCSSVariables).toHaveBeenCalledWith(
    "dark",
    expect.objectContaining({ "--color-background": night.background }),
  )
  const dark = { ...defaultPreferences, darkMode: true }
  apply(dark)
  apply({ ...dark, lightTheme: "Sepia" })
  expect(themes.setTheme).toHaveBeenLastCalledWith("dark")
  expect(themes.updateCSSVariables).toHaveBeenLastCalledWith(
    "light",
    expect.objectContaining({ "--color-background": sepia.background }),
  )
  apply(dark)
  expect(themes.updateCSSVariables).toHaveBeenLastCalledWith(
    "light",
    expect.objectContaining({ "--color-background": day.background }),
  )
})
