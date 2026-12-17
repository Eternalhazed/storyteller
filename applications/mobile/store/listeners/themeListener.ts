import { Uniwind } from "uniwind"

import { localApi } from "@/store/localApi"

import { startAppListening } from "./listenerMiddleware"

const selectPreferences = localApi.endpoints.getGlobalPreferences.select()

startAppListening({
  // Follow the cached values, including optimistic edits and their rollback.
  predicate: (_, current, previous) =>
    current.localApi.queries !== previous.localApi.queries &&
    selectPreferences(current).data !== selectPreferences(previous).data,
  effect: (_, listenerApi) => {
    const { data: preferences } = selectPreferences(listenerApi.getState())
    const { data: previous } = selectPreferences(listenerApi.getOriginalState())
    if (!preferences) return

    // System mode can switch palettes without another preference update.
    for (const mode of ["light", "dark"] as const) {
      const key = `${mode}Theme` as const
      if (
        previous?.[key] === preferences[key] &&
        previous.colorThemes === preferences.colorThemes
      )
        continue

      const theme = preferences.colorThemes.find(
        (candidate) => candidate.name === preferences[key],
      )
      if (!theme) continue

      const { background, foreground } = theme
      Uniwind.updateCSSVariables(mode, {
        "--color-background": background,
        "--color-foreground": foreground,
        "--color-card": background,
        "--color-card-foreground": foreground,
        "--color-secondary-foreground": foreground,
        "--color-secondary": `${foreground}19`,
        "--color-border": `${foreground}38`,
        "--color-input": `${foreground}38`,
      })
    }

    if (previous?.darkMode !== preferences.darkMode) {
      Uniwind.setTheme(
        preferences.darkMode === "auto"
          ? "system"
          : preferences.darkMode
            ? "dark"
            : "light",
      )
    }
  },
})
