import { afterEach, beforeEach, expect, it, vi } from "vitest"

const { positions, updatePosition } = vi.hoisted(() => ({
  positions: [] as { bookUuid: string; timestamp: number }[],
  updatePosition: vi.fn(),
}))

vi.mock("react-native", () => ({ AppState: { currentState: "active" } }))
vi.mock("@/auth/serverSession", () => ({ withServerSession: vi.fn() }))
vi.mock("@/database/positions", () => ({
  getDownloadedPositions: () =>
    Promise.resolve(
      positions.map((position) => ({
        ...position,
        serverUuid: "server",
        username: "reader",
        locator: { href: "chapter.html" },
      })),
    ),
}))
vi.mock("@/database/statuses", () => ({
  getDirtyStatuses: () => Promise.resolve([]),
  setBookStatusClean: vi.fn(),
}))
vi.mock("@/database/servers", () => ({ getServer: vi.fn() }))
vi.mock("@/logger", () => ({ logger: { debug: vi.fn() } }))
vi.mock("@/modules/readium", () => ({ areLocatorsEqual: () => true }))
vi.mock("@/store/actions", () => ({ serverPositionUpdated: vi.fn() }))
vi.mock("@/store/localApi", () => ({
  localApi: {
    endpoints: {
      getGlobalPreferences: { matchFulfilled: vi.fn() },
      updateStatus: { matchFulfilled: vi.fn() },
    },
  },
}))
vi.mock("@/store/serverApi", () => ({
  serverApi: {
    endpoints: {
      updatePosition: { initiate: updatePosition },
      getPosition: { initiate: vi.fn() },
    },
  },
}))
vi.mock("./listenerMiddleware", () => ({ startAppListening: vi.fn() }))

const { syncPositions } = await import("./positionSyncListener")

const dispatch = ((result: Promise<unknown>) => ({
  unwrap: () => result,
})) as unknown as Parameters<typeof syncPositions>[0]
const sent = () =>
  updatePosition.mock.calls.map(
    ([position]) => (position as { bookUuid: string }).bookUuid,
  )

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  updatePosition.mockReset().mockResolvedValue(undefined)
})
afterEach(() => {
  vi.useRealTimers()
})

it("sends a moved position at once and an unchanged one only now and then", async () => {
  positions.splice(
    0,
    positions.length,
    { bookUuid: "a", timestamp: 1 },
    { bookUuid: "b", timestamp: 1 },
  )
  await syncPositions(dispatch)
  expect(sent()).toEqual(["a", "b"])

  vi.advanceTimersByTime(3_000)
  positions[1]!.timestamp = 2
  await syncPositions(dispatch)
  expect(sent()).toEqual(["a", "b", "b"])

  vi.advanceTimersByTime(60_000)
  await syncPositions(dispatch)
  expect(sent()).toEqual(["a", "b", "b", "a", "b"])
})

it("keeps retrying a position the server has not accepted", async () => {
  positions.splice(0, positions.length, { bookUuid: "c", timestamp: 1 })
  updatePosition.mockRejectedValueOnce(new Error("offline"))
  await syncPositions(dispatch)
  vi.advanceTimersByTime(3_000)
  await syncPositions(dispatch)
  vi.advanceTimersByTime(3_000)
  await syncPositions(dispatch)
  expect(sent()).toEqual(["c", "c"])
})
