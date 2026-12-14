import type { OperationSettings } from "@entregado/types"

/** Nicaragua uses UTC-6 throughout the year. Intervals end on the same day. */
export function isBusinessOpen(
  settings: OperationSettings | undefined,
  now: number
): boolean {
  if (!settings) return true
  if (settings.manuallyClosed) return false
  if (!settings.schedule.length) return true
  const local = new Date(now - 6 * 60 * 60 * 1000)
  const clock = local.toISOString().slice(11, 16)
  return settings.schedule.some(
    (day) =>
      day.day === local.getUTCDay() && day.opens <= clock && clock < day.closes
  )
}
