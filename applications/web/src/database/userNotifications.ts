import { sql } from "kysely"

import { type UUID } from "@/uuid"

import { db } from "./connection"

/** How long the inbox keeps a notification for installs that fetch them. */
const KEEP_DAYS = 7
/** At most this many come back per fetch; the cursor picks up the rest. */
const PAGE = 50

export type InboxNotification = {
  id: number
  title: string
  body: string
  data: Record<string, string>
  channel: string | null
  createdAt: string
}

export async function addUserNotification(notification: {
  userId: UUID
  installId?: string | null
  title: string
  body: string
  data: Record<string, string>
  channel?: string | null
}): Promise<void> {
  await db
    .deleteFrom("userNotification")
    .where("userId", "=", notification.userId)
    .where(
      "createdAt",
      "<",
      sql<string>`datetime('now', ${`-${KEEP_DAYS} days`})`,
    )
    .execute()
  await db
    .insertInto("userNotification")
    .values({
      userId: notification.userId,
      installId: notification.installId ?? null,
      title: notification.title,
      body: notification.body,
      data: JSON.stringify(notification.data),
      channel: notification.channel ?? null,
    })
    .execute()
}

/**
 * The reader's notifications after a cursor, oldest first, for one install:
 * those sent to every install and those sent to this one. Without a cursor
 * only the current cursor comes back, so a new install does not replay the
 * week.
 */
export async function listUserNotifications(
  userId: UUID,
  installId: string,
  after: number | null,
): Promise<{ notifications: InboxNotification[]; cursor: number }> {
  const forInstall = db
    .selectFrom("userNotification")
    .where("userId", "=", userId)
    .where((eb) =>
      eb.or([eb("installId", "is", null), eb("installId", "=", installId)]),
    )
  if (after === null) {
    const latest = await forInstall
      .select(({ fn }) => fn.max("id").as("id"))
      .executeTakeFirst()
    return { notifications: [], cursor: latest?.id ?? 0 }
  }
  const rows = await forInstall
    .select(["id", "title", "body", "data", "channel", "createdAt"])
    .where("id", ">", after)
    .orderBy("id")
    .limit(PAGE)
    .execute()
  return { notifications: rows, cursor: rows.at(-1)?.id ?? after }
}
