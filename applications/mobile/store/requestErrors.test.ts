import { expect, test, vi } from "vitest"

import { useRequestConfig } from "@/hooks/useBookRequests"

import { requestErrorMessage } from "./requestErrors"

const getConfig = vi.hoisted(() => vi.fn())
vi.mock("@/store/localApi", () => ({ useListServersQuery: vi.fn() }))
vi.mock("@/store/serverApi", () => ({
  serverApi: { useGetRequestConfigQuery: getConfig },
}))

test("a failed settings check offers a retry instead of reporting requests disabled", () => {
  const server = "00000000-0000-0000-0000-000000000001"
  const refetch = vi.fn()
  getConfig.mockReturnValueOnce({
    isError: true,
    error: { status: 500 },
    refetch,
  })
  const failed = useRequestConfig(server)
  expect(failed.configFailure?.message).toBe("Could not load request settings.")
  failed.configFailure?.retry()
  expect(refetch).toHaveBeenCalledOnce()

  getConfig.mockReturnValueOnce({
    isError: false,
    currentData: { enabled: false },
  })
  const disabled = useRequestConfig(server)
  expect(disabled.configFailure).toBeNull()
  expect(disabled.config?.enabled).toBe(false)
})

test("explains who can renew a sign-in and when a rate-limited search can be retried", () => {
  const signedOut = requestErrorMessage(
    {
      status: 503,
      data: { code: "adapter", reason: "source-signed-out" },
    },
    "Failed",
  )
  expect(signedOut).toMatch(/sign-in renewed.*whoever runs the server/)
  for (const [retryAfter, wait] of [
    [12, "12 seconds"],
    [60, "1 minute"],
    [125, "3 minutes"],
  ] as const) {
    const limited = requestErrorMessage(
      {
        status: 429,
        data: { code: "adapter", reason: "rate-limited", retryAfter },
      },
      "Failed",
    )
    expect(limited).toContain(`Try again in ${wait}.`)
  }
})
