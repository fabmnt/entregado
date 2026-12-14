import type { OrderStatus, PaymentStatus } from "@entregado/types"
import type { getPublicOrder } from "./orders"

const dateTimeFormatter = new Intl.DateTimeFormat("es-NI", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "America/Managua",
})
export type PublicOrder = NonNullable<
  Awaited<ReturnType<typeof getPublicOrder>>
>
export type TrackingStepKey =
  | "received"
  | "preparing"
  | "ready"
  | "inProgress"
  | "finish"
export type TrackingStepState = "done" | "current" | "pending"
export type TrackingStep = {
  key: TrackingStepKey
  label: string
  state: TrackingStepState
  time: string | null
}
export type OrderTracking = {
  status: OrderStatus
  headline: string
  terminal: boolean
  riderName: string | null
  cancelledAt: string | null
  cancellationReason: string | null
  paymentStatus: PaymentStatus
  steps: TrackingStep[]
}
function formatTime(value: string | number | null): string | null {
  return value === null ? null : dateTimeFormatter.format(new Date(value))
}
export function buildOrderTracking(order: PublicOrder): OrderTracking {
  const delivery = order.fulfillment === "delivery"
  const headlines: Record<OrderStatus, string> = {
    pending: "Pedido recibido",
    preparing: "Tu pedido está en preparación",
    ready: delivery ? "Listo para reparto" : "Listo para retirar",
    accepted: "Tu pedido va en camino",
    completed: delivery ? "Entregado" : "Retirado",
    cancelled: "Pedido cancelado",
  }
  const sequence = [
    "pending",
    "preparing",
    "ready",
    ...(delivery ? ["accepted"] : []),
    "completed",
  ]
  const terminal = order.status === "completed" || order.status === "cancelled"
  const rank = sequence.indexOf(order.status)
  const stages: {
    key: TrackingStepKey
    label: string
    time: string | number | null
  }[] = [
    { key: "received", label: "Recibido", time: order.createdAt },
    { key: "preparing", label: "En preparación", time: order.preparingAt },
    {
      key: "ready",
      label: delivery ? "Listo para reparto" : "Listo para retirar",
      time: order.readyAt,
    },
    ...(delivery
      ? [
          {
            key: "inProgress" as const,
            label: "En camino",
            time: order.acceptedAt,
          },
        ]
      : []),
    {
      key: "finish",
      label: delivery ? "Entregado" : "Retirado",
      time: order.completedAt,
    },
  ]
  return {
    status: order.status,
    headline: headlines[order.status],
    terminal,
    riderName: order.riderName,
    cancelledAt: formatTime(order.cancelledAt),
    cancellationReason: order.cancellationReason,
    paymentStatus: order.paymentStatus,
    steps: stages.map((stage, index) => ({
      ...stage,
      time: formatTime(stage.time),
      state:
        index < rank ||
        order.status === "completed" ||
        (order.status === "cancelled" && stage.time !== null)
          ? "done"
          : index === rank && !terminal
            ? "current"
            : "pending",
    })),
  }
}
