import { type Selectable } from "kysely"

import { type UUID } from "@/uuid"

import { db } from "./connection"
import { type DB } from "./schema"

export type UserDevice = Selectable<DB["userDevice"]>

/**
 * Bind an app install to the account it is signed in to. An install belongs
 * to one account at a time: registering it for another account moves it, so
 * a switched account never receives the previous one's notifications.
 */
export async function registerUserDevice(device: {
  installId: string
  userId: UUID
  platform: string
  pushToken: string | null
  /** The app's own id for this server, sent back in each notification. */
  appServerUuid?: string | null
}): Promise<void> {
  const values = { ...device, appServerUuid: device.appServerUuid ?? null }
  await db
    .insertInto("userDevice")
    .values(values)
    .onConflict((oc) =>
      oc.column("installId").doUpdateSet({
        userId: values.userId,
        platform: values.platform,
        pushToken: values.pushToken,
        appServerUuid: values.appServerUuid,
      }),
    )
    .execute()
}

/** One install, only when it is signed in to this account. */
export async function getUserDevice(
  installId: string,
  userId: UUID,
): Promise<UserDevice | undefined> {
  return await db
    .selectFrom("userDevice")
    .selectAll()
    .where("installId", "=", installId)
    .where("userId", "=", userId)
    .executeTakeFirst()
}

/** Signing out forgets the install, but only for the account it belongs to. */
export async function removeUserDevice(
  installId: string,
  userId: UUID,
): Promise<void> {
  await db
    .deleteFrom("userDevice")
    .where("installId", "=", installId)
    .where("userId", "=", userId)
    .execute()
}

export async function getPushTokens(userId: UUID): Promise<
  {
    installId: string
    pushToken: string
    appServerUuid: string | null
  }[]
> {
  const rows = await db
    .selectFrom("userDevice")
    .select(["installId", "pushToken", "appServerUuid"])
    .where("userId", "=", userId)
    .where("pushToken", "is not", null)
    .execute()
  return rows.flatMap(({ installId, pushToken, appServerUuid }) =>
    pushToken ? [{ installId, pushToken, appServerUuid }] : [],
  )
}

/** The push service no longer knows this token; stop sending to it. */
export async function clearPushToken(installId: string): Promise<void> {
  await db
    .updateTable("userDevice")
    .set({ pushToken: null })
    .where("installId", "=", installId)
    .execute()
}
