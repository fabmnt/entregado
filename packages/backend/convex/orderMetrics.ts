import { TableAggregate } from "@convex-dev/aggregate"
import { ConvexError, v } from "convex/values"
import { components, internal } from "./_generated/api"
import type { DataModel, Doc, Id } from "./_generated/dataModel"
import { internalMutation, query, type MutationCtx } from "./_generated/server"
import { requireManagedBusiness } from "./access"

const DAY_MS = 86400000
const NICARAGUA_MIDNIGHT_UTC_MS = 21600000
const BACKFILL_BATCH_SIZE = 50

function metric(name: string, value: (order: Doc<"orders">) => number) {
  return new TableAggregate<{
    Namespace: Id<"businesses">
    Key: number
    DataModel: DataModel
    TableName: "orders"
  }>(components.orderMetrics, {
    name,
    namespace: (order) => order.businessId,
    sortKey: (order) => order._creationTime,
    sumValue: value,
  })
}
const sales = metric("sales", (order) =>
  order.status === "cancelled" ? 0 : order.totalPrice
)
const collected = metric("collected", (order) =>
  order.status !== "cancelled" && order.paymentStatus === "paid"
    ? order.totalPrice
    : 0
)
const completed = metric("completed", (order) =>
  order.status === "completed" ? 1 : 0
)
const cancelled = metric("cancelled", (order) =>
  order.status === "cancelled" ? 1 : 0
)
const metrics = [sales, collected, completed, cancelled]

export async function insertOrderMetrics(
  ctx: MutationCtx,
  orderId: Id<"orders">
) {
  const order = await ctx.db.get("orders", orderId)
  if (!order) throw new Error("Order missing")
  for (const aggregate of metrics)
    await aggregate.insertIfDoesNotExist(ctx, order)
}

// Source and aggregates change within the same transaction, including legacy rows.
export async function patchOrder(
  ctx: MutationCtx,
  orderId: Id<"orders">,
  patch: Partial<Omit<Doc<"orders">, "_id" | "_creationTime">>
) {
  const previous = await ctx.db.get("orders", orderId)
  if (!previous) throw new ConvexError("NOT_FOUND")
  await ctx.db.patch("orders", orderId, patch)
  const next = await ctx.db.get("orders", orderId)
  if (!next) throw new Error("Order missing")
  for (const aggregate of metrics)
    await aggregate.replaceOrInsert(ctx, previous, next)
}

// Run once after deploying, safely resumable and idempotent. Never client-callable.
export const backfill = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const batch = await ctx.db
      .query("orders")
      .paginate({ numItems: BACKFILL_BATCH_SIZE, cursor: args.cursor })
    for (const order of batch.page) await insertOrderMetrics(ctx, order._id)
    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, internal.orderMetrics.backfill, {
        cursor: batch.continueCursor,
      })
      return
    }
    const state = await ctx.db.query("orderMetricState").first()
    if (state)
      await ctx.db.patch("orderMetricState", state._id, { ready: true })
    else await ctx.db.insert("orderMetricState", { ready: true })
  },
})

export const daily = query({
  args: { slug: v.string(), from: v.number() },
  returns: v.object({
    ready: v.boolean(),
    sales: v.number(),
    collected: v.number(),
    pending: v.number(),
    completed: v.number(),
    cancelled: v.number(),
  }),
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    // Nicaragua has a fixed UTC-6 offset. Only local midnight is accepted.
    if (
      !Number.isFinite(args.from) ||
      (args.from - NICARAGUA_MIDNIGHT_UTC_MS) % DAY_MS !== 0
    )
      throw new ConvexError("INVALID_DATE")
    const options = {
      namespace: business._id,
      bounds: {
        lower: { key: args.from, inclusive: true },
        upper: { key: args.from + DAY_MS, inclusive: false },
      },
    }
    const [total, paid, finished, canceled] = await Promise.all([
      sales.sum(ctx, options),
      collected.sum(ctx, options),
      completed.sum(ctx, options),
      cancelled.sum(ctx, options),
    ])
    return {
      ready: (await ctx.db.query("orderMetricState").first())?.ready ?? false,
      sales: total,
      collected: paid,
      pending: total - paid,
      completed: finished,
      cancelled: canceled,
    }
  },
})
