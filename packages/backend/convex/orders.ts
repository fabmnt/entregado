import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server"
import { z } from "zod"
import { ConvexError, v } from "convex/values"
import type { Doc, Id } from "./_generated/dataModel"
import type { MutationCtx, QueryCtx } from "./_generated/server"
import { RateLimiter, MINUTE } from "@convex-dev/rate-limiter"
import { components } from "./_generated/api"
import { env } from "./_generated/server"
import { DEFAULT_OPERATIONS, isOpen } from "./operations"
import { mutation, query } from "./_generated/server"
import {
  isBusinessSuspended,
  requireBusinessBySlug,
  requireManagedBusiness,
  requireRider,
} from "./access"
import { insertOrderMetrics, patchOrder } from "./orderMetrics"
import { parseNicaraguaE164 } from "./phone"
import { productSupportsDelivery } from "./products"
import {
  fulfillmentMode,
  orderView,
  paymentMethod,
  publicOrderView,
} from "./schema"

const requestSchema = z.object({
  source: z.string().min(1).max(128),
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9-]{16,80}$/),
})

const limits = new RateLimiter(components.rateLimiter, {
  phone: { kind: "fixed window", rate: 5, period: 10 * MINUTE },
  origin: { kind: "fixed window", rate: 20, period: 10 * MINUTE },
})

const ORDER_LIST_LIMIT = 100
const RECENT_ORDER_LIMIT = 10
const MAX_ITEM_QUANTITY = 99
const MAX_ORDER_ITEMS = 50
const BUYER_NAME_MAX = 80
const BUYER_LOCATION_MAX = 500

const orderItemInput = v.object({
  productId: v.id("products"),
  quantity: v.number(),
})

type OrderItemDraft = {
  productId: Id<"products">
  productName: string
  unitPrice: number
  quantity: number
  inventoryReserved: boolean
}

async function listOrderItems(
  ctx: QueryCtx | MutationCtx,
  orderId: Id<"orders">
) {
  return await ctx.db
    .query("orderItems")
    .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
    .take(MAX_ORDER_ITEMS)
}

async function toOrderView(ctx: QueryCtx | MutationCtx, doc: Doc<"orders">) {
  const items = await listOrderItems(ctx, doc._id)
  return {
    id: doc._id,
    items: items.map((item) => ({
      id: item._id,
      productId: item.productId,
      productName: item.productName,
      unitPrice: item.unitPrice,
      quantity: item.quantity,
    })),
    itemCount: items.reduce((total, item) => total + item.quantity, 0),
    totalPrice: doc.totalPrice,
    deliveryFee: doc.deliveryFee ?? 0,
    buyerName: doc.buyerName,
    buyerPhone: doc.buyerPhone,
    buyerLocation: doc.buyerLocation ?? null,
    fulfillment: doc.fulfillment,
    status: doc.status,
    paymentMethod: doc.paymentMethod ?? null,
    paymentStatus: doc.paymentStatus ?? "pending",
    riderName: doc.riderName ?? null,
    createdAt: new Date(doc._creationTime).toISOString(),
    cancellationReason: doc.cancellationReason ?? null,
  }
}

async function listOrderViews(
  ctx: QueryCtx | MutationCtx,
  docs: Doc<"orders">[]
) {
  return await Promise.all(docs.map((doc) => toOrderView(ctx, doc)))
}

function optionalLocation(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? ""
  return trimmed.length > 0 ? trimmed : undefined
}

function assertOpenOrder(order: Doc<"orders">) {
  if (order.status === "completed" || order.status === "cancelled") {
    throw new ConvexError("ORDER_NOT_OPEN")
  }
}

// Public receipts hide the buyer name and location. Only the last four
// phone digits are shown for confirmation.
function maskBuyerPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "")
  const last4 = digits.slice(-4)
  if (last4.length === 0) {
    return "****"
  }
  return `**** ${last4}`
}

async function toPublicOrderView(
  ctx: QueryCtx | MutationCtx,
  doc: Doc<"orders">
) {
  const order = await toOrderView(ctx, doc)
  return {
    ...order,
    buyerName: "Cliente",
    buyerPhone: maskBuyerPhone(order.buyerPhone),
    buyerLocation: null,
    preparingAt: doc.preparingAt ?? null,
    readyAt: doc.readyAt ?? null,
    acceptedAt: doc.acceptedAt ?? null,
    completedAt: doc.completedAt ?? null,
    cancelledAt: doc.cancelledAt ?? null,
  }
}

// Prices, names and the total come from the products table, never from the
// client. Duplicate product lines are merged so one product is one line.
async function resolveOrderItems(
  ctx: MutationCtx,
  businessId: Id<"businesses">,
  inputs: { productId: Id<"products">; quantity: number }[],
  wantsDelivery: boolean
): Promise<OrderItemDraft[]> {
  if (inputs.length === 0 || inputs.length > MAX_ORDER_ITEMS) {
    throw new ConvexError("INVALID_ITEMS")
  }

  const quantities = new Map<Id<"products">, number>()
  for (const input of inputs) {
    if (
      !Number.isInteger(input.quantity) ||
      input.quantity < 1 ||
      input.quantity > MAX_ITEM_QUANTITY
    ) {
      throw new ConvexError("INVALID_QUANTITY")
    }

    const merged = (quantities.get(input.productId) ?? 0) + input.quantity
    if (merged > MAX_ITEM_QUANTITY) {
      throw new ConvexError("INVALID_QUANTITY")
    }
    quantities.set(input.productId, merged)
  }

  const items: OrderItemDraft[] = []
  for (const [productId, quantity] of quantities) {
    const product = await ctx.db.get("products", productId)
    if (!product || product.businessId !== businessId || !product.available) {
      throw new ConvexError("NOT_FOUND")
    }
    if (wantsDelivery && !productSupportsDelivery(product)) {
      throw new ConvexError("DELIVERY_NOT_AVAILABLE")
    }

    if (product.stock !== undefined) {
      if (product.stock < quantity) throw new ConvexError("OUT_OF_STOCK")
      await ctx.db.patch("products", product._id, {
        stock: product.stock - quantity,
      })
    }
    items.push({
      inventoryReserved: product.stock !== undefined,
      productId: product._id,
      productName: product.name,
      unitPrice: product.price,
      quantity,
    })
  }

  return items
}

export const getPublic = query({
  args: { slug: v.string(), orderId: v.id("orders") },
  returns: v.union(publicOrderView, v.null()),
  handler: async (ctx, args) => {
    const business = await ctx.db
      .query("businesses")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique()
    if (!business || isBusinessSuspended(business)) {
      return null
    }

    const order = await ctx.db.get("orders", args.orderId)
    if (!order || order.businessId !== business._id) {
      return null
    }
    return await toPublicOrderView(ctx, order)
  },
})

export const listManaged = query({
  args: { slug: v.string(), paginationOpts: paginationOptsValidator },
  returns: v.object({
    open: paginationResultValidator(orderView),
    recent: v.array(orderView),
  }),
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const openResult = await ctx.db
      .query("orders")
      .withIndex("by_businessId_and_open", (q) =>
        q.eq("businessId", business._id).eq("open", true)
      )
      .order("desc")
      .paginate(args.paginationOpts)

    const recentRows = await ctx.db
      .query("orders")
      .withIndex("by_businessId_and_open", (q) =>
        q.eq("businessId", business._id).eq("open", false)
      )
      .order("desc")
      .take(RECENT_ORDER_LIMIT)

    return {
      open: {
        ...openResult,
        page: await listOrderViews(ctx, openResult.page),
      },
      recent: await listOrderViews(ctx, recentRows),
    }
  },
})

export const listForRider = query({
  args: {},
  returns: v.object({
    businessName: v.string(),
    current: v.union(orderView, v.null()),
    recommendedId: v.union(v.id("orders"), v.null()),
    pending: v.array(orderView),
  }),
  handler: async (ctx) => {
    const { rider, business } = await requireRider(ctx)

    const accepted = await ctx.db
      .query("orders")
      .withIndex("by_riderUserId_and_status", (q) =>
        q.eq("riderUserId", rider._id).eq("status", "accepted")
      )
      .take(1)

    const pendingRows = await ctx.db
      .query("orders")
      .withIndex("by_businessId_and_fulfillment_and_status", (q) =>
        q
          .eq("businessId", business._id)
          .eq("fulfillment", "delivery")
          .eq("status", "ready")
      )
      .order("asc")
      .take(ORDER_LIST_LIMIT)

    return {
      businessName: business.name,
      current:
        accepted[0]?.businessId === business._id
          ? await toOrderView(ctx, accepted[0])
          : null,
      recommendedId: pendingRows[0]?._id ?? null,
      pending: (await listOrderViews(ctx, pendingRows)).map((order) => ({
        ...order,
        buyerName: "Cliente",
        buyerPhone: "",
        buyerLocation: null,
      })),
    }
  },
})

export const create = mutation({
  args: {
    slug: v.string(),
    serverSecret: v.optional(v.string()),
    source: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    items: v.array(orderItemInput),
    buyerName: v.string(),
    buyerPhone: v.string(),
    buyerLocation: v.optional(v.string()),
    fulfillment: fulfillmentMode,
    paymentMethod: paymentMethod,
  },
  returns: orderView,
  handler: async (ctx, args) => {
    const business = await requireBusinessBySlug(ctx, args.slug)
    if (isBusinessSuspended(business)) {
      throw new ConvexError("NOT_FOUND")
    }

    if (
      !env.ORDER_SERVER_SECRET ||
      args.serverSecret !== env.ORDER_SERVER_SECRET
    )
      throw new ConvexError("FORBIDDEN")
    const request = requestSchema.safeParse(args)
    if (!request.success) throw new ConvexError("INVALID_REQUEST")
    const { source, idempotencyKey } = request.data
    const fingerprint = JSON.stringify([
      args.items,
      args.buyerName.trim(),
      parseNicaraguaE164(args.buyerPhone),
      args.fulfillment,
      args.paymentMethod,
      optionalLocation(args.buyerLocation) ?? null,
    ])
    const previous = await ctx.db
      .query("orders")
      .withIndex("by_businessId_and_idempotencyKey", (q) =>
        q.eq("businessId", business._id).eq("idempotencyKey", idempotencyKey)
      )
      .unique()
    if (previous) {
      if (previous.requestFingerprint !== fingerprint)
        throw new ConvexError("IDEMPOTENCY_CONFLICT")
      return await toOrderView(ctx, previous)
    }
    const operations = business.operations ?? DEFAULT_OPERATIONS
    if (!isOpen(business.operations, Date.now()))
      throw new ConvexError("STORE_CLOSED")
    if (!operations[args.fulfillment])
      throw new ConvexError("FULFILLMENT_DISABLED")
    if (
      !(operations.paymentMethods as readonly string[]).includes(
        args.paymentMethod
      )
    )
      throw new ConvexError("PAYMENT_DISABLED")
    const buyerName = args.buyerName.trim()
    if (buyerName.length === 0 || buyerName.length > BUYER_NAME_MAX) {
      throw new ConvexError("INVALID_BUYER_NAME")
    }

    const buyerPhone = parseNicaraguaE164(args.buyerPhone)
    const wantsDelivery = args.fulfillment === "delivery"

    const buyerLocation = optionalLocation(args.buyerLocation)
    if (wantsDelivery) {
      if (!buyerLocation || buyerLocation.length > BUYER_LOCATION_MAX) {
        throw new ConvexError("INVALID_LOCATION")
      }
    }

    const phoneQuota = await limits.limit(ctx, "phone", {
      key: `${business._id}:${buyerPhone}`,
    })
    const sourceQuota = await limits.limit(ctx, "origin", { key: source })
    if (!phoneQuota.ok || !sourceQuota.ok) throw new ConvexError("RATE_LIMITED")
    const items = await resolveOrderItems(
      ctx,
      business._id,
      args.items,
      wantsDelivery
    )
    const deliveryFee = wantsDelivery ? operations.deliveryFee : 0
    const totalPrice =
      Math.round(
        (deliveryFee +
          items.reduce(
            (total, item) => total + item.unitPrice * item.quantity,
            0
          )) *
          100
      ) / 100

    const id = await ctx.db.insert("orders", {
      businessId: business._id,
      buyerName,
      buyerPhone,
      ...(wantsDelivery && buyerLocation ? { buyerLocation } : {}),
      fulfillment: wantsDelivery ? "delivery" : "pickup",
      status: "pending",
      open: true,
      totalPrice,
      deliveryFee,
      idempotencyKey: idempotencyKey,
      requestFingerprint: fingerprint,
      paymentMethod: args.paymentMethod,
      paymentStatus: "pending",
    })
    await insertOrderMetrics(ctx, id)
    for (const item of items) {
      await ctx.db.insert("orderItems", { orderId: id, ...item })
    }

    const row = await ctx.db.get("orders", id)
    if (!row) {
      throw new Error("Insert did not persist the order")
    }
    return await toOrderView(ctx, row)
  },
})

export const accept = mutation({
  args: { orderId: v.id("orders") },
  returns: orderView,
  handler: async (ctx, args) => {
    const { user, rider, business } = await requireRider(ctx)
    const order = await ctx.db.get("orders", args.orderId)
    if (!order || order.businessId !== business._id) {
      throw new ConvexError("NOT_FOUND")
    }
    if (order.fulfillment !== "delivery" || order.status !== "ready") {
      throw new ConvexError("ORDER_NOT_AVAILABLE")
    }

    const alreadyAccepted = await ctx.db
      .query("orders")
      .withIndex("by_riderUserId_and_status", (q) =>
        q.eq("riderUserId", rider._id).eq("status", "accepted")
      )
      .take(1)
    if (alreadyAccepted.length > 0) {
      throw new ConvexError("HAS_ACTIVE_ORDER")
    }

    // The owner edits the rider name in the panel, so prefer that profile name.
    const riderName = rider.name?.trim() || user.name.trim() || user.email
    await patchOrder(ctx, order._id, {
      status: "accepted",
      acceptedAt: Date.now(),
      riderUserId: rider._id,
      riderName,
    })
    const row = await ctx.db.get("orders", order._id)
    if (!row) {
      throw new Error("Update did not persist the order")
    }
    return await toOrderView(ctx, row)
  },
})

export const completeAsRider = mutation({
  args: { orderId: v.id("orders") },
  returns: orderView,
  handler: async (ctx, args) => {
    const { rider, business } = await requireRider(ctx)
    const order = await ctx.db.get("orders", args.orderId)
    if (!order || order.businessId !== business._id) {
      throw new ConvexError("NOT_FOUND")
    }
    if (
      order.fulfillment !== "delivery" ||
      order.status !== "accepted" ||
      order.riderUserId !== rider._id
    ) {
      throw new ConvexError("ORDER_NOT_AVAILABLE")
    }

    if (order.paymentMethod === "transfer" && order.paymentStatus !== "paid") {
      throw new ConvexError("PAYMENT_REQUIRED")
    }
    await patchOrder(ctx, order._id, {
      ...(order.paymentMethod === "cash_on_delivery"
        ? { paymentStatus: "paid" as const, paidAt: Date.now() }
        : {}),
      status: "completed",
      open: false,
      completedAt: Date.now(),
    })
    const row = await ctx.db.get("orders", order._id)
    if (!row) {
      throw new Error("Update did not persist the order")
    }
    return await toOrderView(ctx, row)
  },
})

export const completeAsOwner = mutation({
  args: { slug: v.string(), orderId: v.id("orders") },
  returns: orderView,
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const order = await ctx.db.get("orders", args.orderId)
    if (!order || order.businessId !== business._id) {
      throw new ConvexError("NOT_FOUND")
    }
    if (order.fulfillment !== "pickup") {
      throw new ConvexError("ORDER_NOT_AVAILABLE")
    }
    if (order.status !== "ready") {
      throw new ConvexError("ORDER_NOT_AVAILABLE")
    }

    if (order.paymentMethod === "transfer" && order.paymentStatus !== "paid") {
      throw new ConvexError("PAYMENT_REQUIRED")
    }
    await patchOrder(ctx, order._id, {
      ...(order.paymentMethod === "cash_on_delivery"
        ? { paymentStatus: "paid" as const, paidAt: Date.now() }
        : {}),
      status: "completed",
      open: false,
      completedAt: Date.now(),
    })
    const row = await ctx.db.get("orders", order._id)
    if (!row) {
      throw new Error("Update did not persist the order")
    }
    return await toOrderView(ctx, row)
  },
})

export const cancelAsOwner = mutation({
  args: { slug: v.string(), orderId: v.id("orders"), reason: v.string() },
  returns: orderView,
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const order = await ctx.db.get("orders", args.orderId)
    if (!order || order.businessId !== business._id) {
      throw new ConvexError("NOT_FOUND")
    }
    assertOpenOrder(order)
    const reason = args.reason.trim()
    if (!reason || reason.length > 500) throw new ConvexError("INVALID_REASON")

    for (const item of await listOrderItems(ctx, order._id)) {
      if (!item.inventoryReserved) continue
      const product = await ctx.db.get("products", item.productId)
      if (
        product &&
        product.businessId === business._id &&
        product.stock !== undefined
      ) {
        await ctx.db.patch("products", product._id, {
          stock: product.stock + item.quantity,
        })
      }
    }
    await patchOrder(ctx, order._id, {
      cancellationReason: reason,
      status: "cancelled",
      open: false,
      cancelledAt: Date.now(),
    })
    const row = await ctx.db.get("orders", order._id)
    if (!row) {
      throw new Error("Update did not persist the order")
    }
    return await toOrderView(ctx, row)
  },
})

export const setPaidAsOwner = mutation({
  args: {
    slug: v.string(),
    orderId: v.id("orders"),
    paid: v.boolean(),
  },
  returns: orderView,
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const order = await ctx.db.get("orders", args.orderId)
    if (!order || order.businessId !== business._id) {
      throw new ConvexError("NOT_FOUND")
    }

    if (order.status === "cancelled") throw new ConvexError("ORDER_NOT_OPEN")
    await patchOrder(ctx, order._id, {
      paymentStatus: args.paid ? "paid" : "pending",
      paidAt: args.paid ? Date.now() : undefined,
    })
    const row = await ctx.db.get("orders", order._id)
    if (!row) {
      throw new Error("Update did not persist the order")
    }
    return await toOrderView(ctx, row)
  },
})

export const advanceAsOwner = mutation({
  args: {
    slug: v.string(),
    orderId: v.id("orders"),
    status: v.union(v.literal("preparing"), v.literal("ready")),
  },
  returns: orderView,
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const order = await ctx.db.get("orders", args.orderId)
    if (!order || order.businessId !== business._id)
      throw new ConvexError("NOT_FOUND")
    const expected = args.status === "preparing" ? "pending" : "preparing"
    if (order.status !== expected) throw new ConvexError("ORDER_NOT_AVAILABLE")
    await patchOrder(ctx, order._id, {
      status: args.status,
      ...(args.status === "preparing"
        ? { preparingAt: Date.now() }
        : { readyAt: Date.now() }),
    })
    return await toOrderView(ctx, { ...order, status: args.status })
  },
})

export const history = query({
  args: {
    slug: v.string(),
    from: v.number(),
    to: v.number(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(orderView),
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    if (
      !Number.isFinite(args.from) ||
      !Number.isFinite(args.to) ||
      args.from >= args.to
    )
      throw new ConvexError("INVALID_DATE")
    const result = await ctx.db
      .query("orders")
      .withIndex("by_businessId", (q) =>
        q
          .eq("businessId", business._id)
          .gte("_creationTime", args.from)
          .lt("_creationTime", args.to)
      )
      .order("desc")
      .paginate(args.paginationOpts)
    return { ...result, page: await listOrderViews(ctx, result.page) }
  },
})
