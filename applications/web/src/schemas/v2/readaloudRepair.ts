import z from "zod"

export const ReadaloudRepairRequestSchemaV2 = z.object({
  reason: z.enum(["device-error", "sync-failed"]),
  error: z.string().max(2000).optional(),
  fingerprint: z.string().nullable().optional(),
})

export const ReadaloudRepairResponseSchemaV2 = z.object({
  outcome: z.enum(["fixed", "repairing", "device", "unavailable"]),
  message: z.string(),
})
