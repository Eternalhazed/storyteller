import { type UUID, randomUUID } from "@/uuid"

import { db } from "./db"
import {
  type BookPreferences,
  type Preferences,
  defaultPreferences,
} from "./preferencesTypes"

export async function getPreferences(): Promise<Preferences> {
  const rows = await db
    .selectFrom("preferences")
    .select(["name", "value"])
    .execute()

  const preferences = rows.reduce(
    (acc, row) => ({
      ...acc,
      [row.name]:
        // We configured Kysely to auto-parse JSON objects and arrays,
        // so we need to guard against values that have already been parsed
        typeof row.value === "string"
          ? (JSON.parse(row.value) as Preferences[keyof Preferences])
          : row.value,
    }),
    { readaloudOptions: defaultPreferences.readaloudOptions } as Preferences,
  )
  // The initial migration seeds the named default. Picker colors are hex.
  if (preferences.readaloudColor === "yellow") {
    preferences.readaloudColor = defaultPreferences.readaloudColor
  }
  return preferences
}

export async function getPreference<Name extends keyof Preferences>(
  name: Name,
): Promise<Preferences[Name]> {
  const { value } = await db
    .selectFrom("preferences")
    .select("value")
    .where("name", "=", name)
    .executeTakeFirstOrThrow()

  // We configured Kysely to auto-parse JSON objects and arrays,
  // so we need to guard against values that have already been parsed
  return typeof value === "string"
    ? (JSON.parse(value) as Preferences[Name])
    : value
}

export async function updatePreference(
  name: keyof Preferences,
  value: Preferences[keyof Preferences],
) {
  await db
    .updateTable("preferences")
    .set({ value: JSON.stringify(value) })
    .where("name", "=", name)
    .execute()
}

type AppearanceKey = keyof BookPreferences & keyof Preferences
export type AppearanceEdit =
  | { bookUuid: UUID; values: Pick<BookPreferences, AppearanceKey> }
  | { bookUuid?: never; values: Pick<Preferences, AppearanceKey> }

// A preset and its resets must be committed together, never half applied.
export async function saveAppearance({ bookUuid, values }: AppearanceEdit) {
  await db.transaction().execute(async (tr) => {
    for (const name of [
      "typography",
      "layout",
      "readaloudOptions",
      "readaloudColor",
      "readaloudDecoratorStyle",
    ] as const) {
      const setting = values[name]
      if (
        bookUuid &&
        (setting === undefined ||
          (typeof setting === "object" && !Object.keys(setting).length))
      ) {
        await tr
          .deleteFrom("bookPreferences")
          .where("bookUuid", "=", bookUuid)
          .where("name", "=", name)
          .execute()
        continue
      }
      if (setting === undefined) continue
      const value = JSON.stringify(setting)
      if (bookUuid) {
        await tr
          .insertInto("bookPreferences")
          .values({ uuid: randomUUID(), bookUuid, name, value })
          .onConflict((oc) =>
            oc.columns(["bookUuid", "name"]).doUpdateSet({ value }),
          )
          .execute()
      } else {
        const result = await tr
          .updateTable("preferences")
          .set({ value })
          .where("name", "=", name)
          .executeTakeFirst()
        if (Number(result.numUpdatedRows) === 0) {
          await tr
            .insertInto("preferences")
            .values({ uuid: randomUUID(), name, value })
            .execute()
        }
      }
    }
  })
}
