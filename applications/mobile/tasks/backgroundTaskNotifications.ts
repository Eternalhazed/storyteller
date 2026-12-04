import * as BackgroundTask from "expo-background-task"
import * as TaskManager from "expo-task-manager"

import { checkInbox } from "@/pushNotifications"

const BACKGROUND_NOTIFICATIONS_TASK = "background-notifications"

// Installs without Google push (Fire tablets, or by the reader's choice)
// fetch their notifications; the check does nothing on the others.
TaskManager.defineTask(BACKGROUND_NOTIFICATIONS_TASK, async () => {
  await checkInbox()
  return BackgroundTask.BackgroundTaskResult.Success
})

/**
 * Every background task shares one schedule, set by the last registration,
 * so this one runs after the position sync registers and sets it to Android's
 * shortest interval.
 */
export async function registerNotificationsTaskAsync() {
  await BackgroundTask.registerTaskAsync(BACKGROUND_NOTIFICATIONS_TASK, {
    minimumInterval: 15,
  })
}
