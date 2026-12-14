/// <reference types="vite/client" />
import rateLimiter from "@convex-dev/rate-limiter/test"
import { convexTest } from "convex-test"
import betterAuth from "@convex-dev/better-auth/test"
import aggregate from "@convex-dev/aggregate/test"
import { expect, test, vi } from "vitest"
import { api, components, internal } from "./_generated/api"
import type { Id } from "./_generated/dataModel"
import schema from "./schema"

const modules = import.meta.glob("./**/*.ts")
async function setup() {
  const t = convexTest(schema, modules)
  betterAuth.register(t)
  rateLimiter.register(t)
  process.env.ORDER_SERVER_SECRET = "synthetic-test-server-secret"
  aggregate.register(t, "orderMetrics")
  const account = async (
    name: string,
    kind: "business_owner" | "rider",
    businessId?: Id<"businesses">
  ) => {
    const { userId, sessionId, profileId } = await t.run(async (ctx) => {
      const user = await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "user",
          data: {
            name,
            email: `${name}@example.test`,
            emailVerified: true,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        },
      })
      const session = await ctx.runMutation(
        components.betterAuth.adapter.create,
        {
          input: {
            model: "session",
            data: {
              userId: user._id,
              token: name,
              expiresAt: Date.now() + 365 * 86400000,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
          },
        }
      )
      const profileId = await ctx.db.insert("users", {
        authUserId: user._id,
        kind,
        name,
        ...(businessId ? { businessId } : {}),
      })
      return { userId: user._id, sessionId: session._id, profileId }
    })
    return {
      client: t.withIdentity({
        subject: userId,
        issuer: "https://test.local",
        tokenIdentifier: `test|${name}`,
        sessionId,
      }),
      profileId,
    }
  }
  const owner = await account("owner", "business_owner")
  const outsider = await account("outsider", "business_owner")
  const businessId = await t.run((ctx) =>
    ctx.db.insert("businesses", {
      slug: "shop",
      name: "Shop",
      kind: "food",
      description: "",
      advantages: "",
      scope: "",
      productPitch: "",
      ownerTokenIdentifier: "test|owner",
    })
  )
  const rider = await account("rider", "rider", businessId)
  const rider2 = await account("rider2", "rider", businessId)
  const productId = await t.run((ctx) =>
    ctx.db.insert("products", {
      businessId,
      name: "Product",
      description: "",
      price: 100,
      available: true,
      supportsDelivery: true,
    })
  )
  const create = (
    fulfillment: "delivery" | "pickup" = "delivery",
    paymentMethod: "cash_on_delivery" | "transfer" = "cash_on_delivery"
  ) =>
    t.mutation(api.orders.create, {
      source: "trusted-source",
      serverSecret: process.env.ORDER_SERVER_SECRET,
      idempotencyKey: crypto.randomUUID(),
      slug: "shop",
      items: [{ productId, quantity: 2 }],
      buyerName: "Private Buyer",
      buyerPhone: "88882222",
      buyerLocation: "Private address",
      fulfillment,
      paymentMethod,
    })
  const ready = async (orderId: Id<"orders">) => {
    await owner.client.mutation(api.orders.advanceAsOwner, {
      slug: "shop",
      orderId,
      status: "preparing",
    })
    await owner.client.mutation(api.orders.advanceAsOwner, {
      slug: "shop",
      orderId,
      status: "ready",
    })
  }
  return {
    t,
    owner: owner.client,
    outsider: outsider.client,
    rider: rider.client,
    rider2: rider2.client,
    riderId: rider.profileId,
    businessId,
    create,
    ready,
  }
}

test("delivery lifecycle, privacy, atomic collection and daily summary", async () => {
  const { t, owner, rider, rider2, create, ready } = await setup()
  const order = await create()
  expect(order.status).toBe("pending")
  expect((await rider.query(api.orders.listForRider, {})).pending).toHaveLength(
    0
  )
  await expect(
    rider.mutation(api.orders.accept, { orderId: order.id })
  ).rejects.toThrow("ORDER_NOT_AVAILABLE")
  await ready(order.id)
  const board = await rider.query(api.orders.listForRider, {})
  expect(board.pending[0]).toMatchObject({
    buyerName: "Cliente",
    buyerPhone: "",
    buyerLocation: null,
  })
  expect(JSON.stringify(board)).not.toContain("Private")
  const publicOrder = await t.query(api.orders.getPublic, {
    slug: "shop",
    orderId: order.id,
  })
  expect(publicOrder).toMatchObject({
    buyerName: "Cliente",
    buyerLocation: null,
    buyerPhone: "**** 2222",
  })
  await rider.mutation(api.orders.accept, { orderId: order.id })
  expect(
    (await rider.query(api.orders.listForRider, {})).current?.buyerLocation
  ).toBe("Private address")
  expect((await rider2.query(api.orders.listForRider, {})).current).toBeNull()
  await expect(
    rider2.mutation(api.orders.completeAsRider, { orderId: order.id })
  ).rejects.toThrow()
  const completed = await rider.mutation(api.orders.completeAsRider, {
    orderId: order.id,
  })
  expect(completed).toMatchObject({
    status: "completed",
    paymentStatus: "paid",
  })
  expect(await t.run((ctx) => ctx.db.get("orders", order.id))).toMatchObject({
    open: false,
    paymentStatus: "paid",
  })
  const day = Date.parse(
    `${new Intl.DateTimeFormat("en-CA", { timeZone: "America/Managua" }).format(new Date())}T00:00:00-06:00`
  )
  await t.mutation(internal.orderMetrics.backfill, { cursor: null })
  expect(
    await owner.query(api.orderMetrics.daily, { slug: "shop", from: day })
  ).toMatchObject({
    ready: true,
    sales: 200,
    collected: 200,
    pending: 0,
    completed: 1,
    cancelled: 0,
  })
})

test("pickup transitions and transfer payment confirmation", async () => {
  const { owner, rider, create, ready } = await setup()
  const order = await create("pickup", "transfer")
  await expect(
    owner.mutation(api.orders.completeAsOwner, {
      slug: "shop",
      orderId: order.id,
    })
  ).rejects.toThrow("ORDER_NOT_AVAILABLE")
  await expect(
    owner.mutation(api.orders.advanceAsOwner, {
      slug: "shop",
      orderId: order.id,
      status: "ready",
    })
  ).rejects.toThrow("ORDER_NOT_AVAILABLE")
  await ready(order.id)
  await expect(
    rider.mutation(api.orders.accept, { orderId: order.id })
  ).rejects.toThrow("ORDER_NOT_AVAILABLE")
  await expect(
    owner.mutation(api.orders.completeAsOwner, {
      slug: "shop",
      orderId: order.id,
    })
  ).rejects.toThrow("PAYMENT_REQUIRED")
  await owner.mutation(api.orders.setPaidAsOwner, {
    slug: "shop",
    orderId: order.id,
    paid: true,
  })
  expect(
    await owner.mutation(api.orders.completeAsOwner, {
      slug: "shop",
      orderId: order.id,
    })
  ).toMatchObject({ status: "completed", paymentStatus: "paid" })
})

test("owner permissions, cancellation reason, terminal states and tenant isolation", async () => {
  const { t, owner, outsider, rider, create } = await setup()
  const order = await create()
  for (const client of [outsider, rider, t]) {
    await expect(
      client.mutation(api.orders.advanceAsOwner, {
        slug: "shop",
        orderId: order.id,
        status: "preparing",
      })
    ).rejects.toThrow()
    await expect(
      client.query(api.orders.history, {
        slug: "shop",
        from: 0,
        to: Date.now(),
        paginationOpts: { numItems: 20, cursor: null },
      })
    ).rejects.toThrow()
    await expect(
      client.mutation(api.orders.setPaidAsOwner, {
        slug: "shop",
        orderId: order.id,
        paid: true,
      })
    ).rejects.toThrow()
  }
  await expect(
    owner.mutation(api.orders.cancelAsOwner, {
      slug: "shop",
      orderId: order.id,
      reason: " ",
    })
  ).rejects.toThrow("INVALID_REASON")
  await owner.mutation(api.orders.cancelAsOwner, {
    slug: "shop",
    orderId: order.id,
    reason: "Producto no disponible",
  })
  expect(await t.run((ctx) => ctx.db.get("orders", order.id))).toMatchObject({
    status: "cancelled",
    open: false,
    cancellationReason: "Producto no disponible",
  })
  await expect(
    owner.mutation(api.orders.setPaidAsOwner, {
      slug: "shop",
      orderId: order.id,
      paid: true,
    })
  ).rejects.toThrow("ORDER_NOT_OPEN")
  await expect(
    owner.mutation(api.orders.cancelAsOwner, {
      slug: "shop",
      orderId: order.id,
      reason: "Again",
    })
  ).rejects.toThrow("ORDER_NOT_OPEN")
  expect(
    await t.query(api.orders.getPublic, { slug: "other", orderId: order.id })
  ).toBeNull()
})

test("competing riders and one active assignment per rider", async () => {
  const { rider, rider2, create, ready } = await setup()
  const order = await create()
  await ready(order.id)
  const results = await Promise.allSettled([
    rider.mutation(api.orders.accept, { orderId: order.id }),
    rider2.mutation(api.orders.accept, { orderId: order.id }),
  ])
  expect(
    results.filter((result) => result.status === "fulfilled")
  ).toHaveLength(1)
  const winner = results[0]?.status === "fulfilled" ? rider : rider2
  const second = await create()
  await ready(second.id)
  await expect(
    winner.mutation(api.orders.accept, { orderId: second.id })
  ).rejects.toThrow("HAS_ACTIVE_ORDER")
})

test("deactivation releases accepted legacy orders as ready and revokes personal data", async () => {
  const { t, owner, rider, rider2, riderId, create, ready } = await setup()
  const order = await create()
  await ready(order.id)
  await rider.mutation(api.orders.accept, { orderId: order.id })
  await owner.mutation(api.riders.setActive, {
    slug: "shop",
    riderId,
    active: false,
  })
  expect(await t.run((ctx) => ctx.db.get("orders", order.id))).toMatchObject({
    status: "ready",
    open: true,
  })
  await expect(rider.query(api.orders.listForRider, {})).rejects.toThrow(
    "RIDER_INACTIVE"
  )
  await expect(
    rider.mutation(api.orders.completeAsRider, { orderId: order.id })
  ).rejects.toThrow("RIDER_INACTIVE")
  expect(
    (await rider2.query(api.orders.listForRider, {})).pending[0]?.buyerLocation
  ).toBeNull()
  await rider2.mutation(api.orders.accept, { orderId: order.id })
})

test("history pagination, exact date boundaries and idempotent legacy backfill", async () => {
  const { t, owner, create } = await setup()
  const from =
    Math.floor((Date.now() - 21600000) / 86400000 + 1) * 86400000 + 21600000
  const clock = vi.spyOn(Date, "now")
  clock.mockReturnValue(from)
  const a = await create()
  clock.mockReturnValue(from + 86399999)
  const c = await create()
  clock.mockReturnValue(from + 86400000)
  const b = await create()
  clock.mockRestore()
  const first = await owner.query(api.orders.history, {
    slug: "shop",
    from,
    to: from + 86400000,
    paginationOpts: { numItems: 1, cursor: null },
  })
  expect(first.page.map((order) => order.id)).toEqual([c.id])
  expect(first.isDone).toBe(false)
  const second = await owner.query(api.orders.history, {
    slug: "shop",
    from,
    to: from + 86400000,
    paginationOpts: { numItems: 1, cursor: first.continueCursor },
  })
  expect(second.page.map((order) => order.id)).toEqual([a.id])
  await t.mutation(internal.orderMetrics.backfill, { cursor: null })
  await t.mutation(internal.orderMetrics.backfill, { cursor: null })
  expect(
    await owner.query(api.orderMetrics.daily, { slug: "shop", from })
  ).toMatchObject({ sales: 400, pending: 400 })
  // Boundary query uses the source index and excludes the next local day.
  expect(
    (
      await owner.query(api.orders.history, {
        slug: "shop",
        from: from + 86400000,
        to: from + 172800000,
        paginationOpts: { numItems: 1, cursor: null },
      })
    ).page[0]?.id
  ).toBe(b.id)
})

test("legacy accepted records remain deliverable and backfill is idempotent", async () => {
  const { t, owner, rider, riderId, businessId } = await setup()
  const legacyId = await t.run((ctx) =>
    ctx.db.insert("orders", {
      businessId,
      buyerName: "Legacy",
      buyerPhone: "+50588882222",
      fulfillment: "delivery",
      status: "accepted",
      open: true,
      totalPrice: 75,
      riderUserId: riderId,
      riderName: "rider",
    })
  )
  await t.mutation(internal.orderMetrics.backfill, { cursor: null })
  await t.mutation(internal.orderMetrics.backfill, { cursor: null })
  expect(
    await rider.mutation(api.orders.completeAsRider, { orderId: legacyId })
  ).toMatchObject({ status: "completed", paymentStatus: "pending" })
  const from = Date.parse(
    `${new Intl.DateTimeFormat("en-CA", { timeZone: "America/Managua" }).format(new Date())}T00:00:00-06:00`
  )
  expect(
    await owner.query(api.orderMetrics.daily, { slug: "shop", from })
  ).toMatchObject({ sales: 75, collected: 0, pending: 75, completed: 1 })
})

test("same rider cannot concurrently take two orders, and payment corrections preserve totals", async () => {
  const { t, owner, rider, create, ready } = await setup()
  const a = await create()
  const b = await create()
  await ready(a.id)
  await ready(b.id)
  const attempts = await Promise.allSettled([
    rider.mutation(api.orders.accept, { orderId: a.id }),
    rider.mutation(api.orders.accept, { orderId: b.id }),
  ])
  expect(
    attempts.filter((result) => result.status === "fulfilled")
  ).toHaveLength(1)
  await owner.mutation(api.orders.setPaidAsOwner, {
    slug: "shop",
    orderId: a.id,
    paid: true,
  })
  await owner.mutation(api.orders.setPaidAsOwner, {
    slug: "shop",
    orderId: a.id,
    paid: true,
  })
  await owner.mutation(api.orders.setPaidAsOwner, {
    slug: "shop",
    orderId: a.id,
    paid: false,
  })
  await owner.mutation(api.orders.cancelAsOwner, {
    slug: "shop",
    orderId: a.id,
    reason: "Cancelación de prueba",
  })
  const from = Date.parse(
    `${new Intl.DateTimeFormat("en-CA", { timeZone: "America/Managua" }).format(new Date())}T00:00:00-06:00`
  )
  await t.mutation(internal.orderMetrics.backfill, { cursor: null })
  expect(
    await owner.query(api.orderMetrics.daily, { slug: "shop", from })
  ).toMatchObject({ sales: 200, collected: 0, pending: 200, cancelled: 1 })
})

test("rider business reassignment cannot expose another tenant and suspension revokes access", async () => {
  const { t, rider, rider2, riderId, businessId, create, ready } = await setup()
  const order = await create()
  await ready(order.id)
  await rider.mutation(api.orders.accept, { orderId: order.id })
  const otherBusinessId = await t.run((ctx) =>
    ctx.db.insert("businesses", {
      slug: "other",
      name: "Other",
      kind: "food",
      description: "",
      advantages: "",
      scope: "",
      productPitch: "",
    })
  )
  await t.run((ctx) =>
    ctx.db.patch("users", riderId, { businessId: otherBusinessId })
  )
  expect((await rider.query(api.orders.listForRider, {})).current).toBeNull()
  await expect(
    rider.mutation(api.orders.completeAsRider, { orderId: order.id })
  ).rejects.toThrow("NOT_FOUND")
  await t.run((ctx) =>
    ctx.db.patch("businesses", businessId, { suspendedAt: Date.now() })
  )
  await expect(rider2.query(api.orders.listForRider, {})).rejects.toThrow(
    "FORBIDDEN"
  )
})
