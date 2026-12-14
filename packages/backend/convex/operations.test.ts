/// <reference types="vite/client" />
import aggregate from "@convex-dev/aggregate/test"
import type { FunctionReturnType } from "convex/server"
import { convexTest } from "convex-test"
import rateLimiter from "@convex-dev/rate-limiter/test"
import { beforeEach, expect, test, vi } from "vitest"
import { api } from "./_generated/api"
import schema from "./schema"
import { isOpen } from "./operations"

vi.mock("./identity", () => ({
  requireSignedInUser: async (ctx: {
    auth: { getUserIdentity: () => Promise<{ tokenIdentifier: string } | null> }
  }) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw new Error("UNAUTHENTICATED")
    return { tokenIdentifier: identity.tokenIdentifier, kind: "business_owner" }
  },
}))
const modules = import.meta.glob("./**/*.ts")
beforeEach(() => {
  process.env.ORDER_SERVER_SECRET = "synthetic-test-server-secret"
})
async function setup(stock = 2) {
  const t = convexTest(schema, modules)
  rateLimiter.register(t)
  aggregate.register(t, "orderMetrics")
  const owner = t.withIdentity({
    subject: "owner",
    issuer: "https://test.local",
    tokenIdentifier: "owner",
  })
  const businessId = await t.run((ctx) =>
    ctx.db.insert("businesses", {
      slug: "sample",
      name: "Prueba",
      kind: "food",
      description: "",
      advantages: "",
      scope: "",
      productPitch: "",
      ownerTokenIdentifier: "owner",
    })
  )
  const productId = await t.run((ctx) =>
    ctx.db.insert("products", {
      businessId,
      name: "Producto",
      description: "",
      price: 10,
      available: true,
      stock,
    })
  )
  const args = {
    slug: "sample",
    serverSecret: process.env.ORDER_SERVER_SECRET,
    source: "trusted-source",
    idempotencyKey: "unique-request-key-001",
    buyerName: "Comprador",
    buyerPhone: "88887777",
    fulfillment: "pickup" as const,
    paymentMethod: "cash_on_delivery" as const,
    items: [{ productId, quantity: 1 }],
  }
  return { t, owner, businessId, productId, args }
}

test("reintento idéntico guarda un pedido y reserva una sola unidad", async () => {
  const { t, args, productId } = await setup()
  const first = await t.mutation(api.orders.create, args)
  const second = await t.mutation(api.orders.create, args)
  expect(first.id).toBe(second.id)
  expect(await t.run((ctx) => ctx.db.get("products", productId))).toMatchObject(
    { stock: 1 }
  )
  expect(await t.run((ctx) => ctx.db.query("orders").collect())).toHaveLength(1)
  await expect(
    t.mutation(api.orders.create, { ...args, buyerName: "Otro" })
  ).rejects.toThrow("IDEMPOTENCY_CONFLICT")
})

test("agotado rechaza y cancelar restituye una sola vez", async () => {
  const { t, owner, args, productId } = await setup(1)
  const order = await t.mutation(api.orders.create, args)
  await expect(
    t.mutation(api.orders.create, {
      ...args,
      idempotencyKey: "unique-request-key-002",
    })
  ).rejects.toThrow("OUT_OF_STOCK")
  await owner.mutation(api.orders.cancelAsOwner, {
    reason: "Solicitud del cliente",
    slug: args.slug,
    orderId: order.id,
  })
  await expect(
    owner.mutation(api.orders.cancelAsOwner, {
      reason: "Solicitud del cliente",
      slug: args.slug,
      orderId: order.id,
    })
  ).rejects.toThrow("ORDER_NOT_OPEN")
  expect(await t.run((ctx) => ctx.db.get("products", productId))).toMatchObject(
    { stock: 1 }
  )
})

test("sin credencial del servidor no hay bypass público", async () => {
  const { t, args } = await setup()
  await expect(
    t.mutation(api.orders.create, { ...args, serverSecret: undefined })
  ).rejects.toThrow("FORBIDDEN")
  await expect(
    t.mutation(api.orders.create, { ...args, serverSecret: "forged" })
  ).rejects.toThrow("FORBIDDEN")
})

test("aislamiento de catálogo, inventario y configuración entre negocios", async () => {
  const { t, args, productId } = await setup()
  await t.run((ctx) =>
    ctx.db.insert("businesses", {
      slug: "other",
      name: "Otro",
      kind: "food",
      description: "",
      advantages: "",
      scope: "",
      productPitch: "",
      ownerTokenIdentifier: "other",
    })
  )
  await expect(
    t.mutation(api.orders.create, { ...args, slug: "other" })
  ).rejects.toThrow("NOT_FOUND")
  expect(
    await t.query(api.products.getAvailableForStore, {
      slug: "other",
      productId,
    })
  ).toBeNull()
  expect(await t.run((ctx) => ctx.db.get("products", productId))).toMatchObject(
    { stock: 2 }
  )
})

test("tarifa persistida, cierre manual, modalidades y pagos se validan en servidor", async () => {
  const { t, owner, args, businessId } = await setup(10)
  const settings = {
    manuallyClosed: false,
    pickup: true,
    delivery: true,
    deliveryFee: 25.5,
    preparationMinutes: 20,
    paymentMethods: ["transfer" as const],
    schedule: [],
  }
  await owner.mutation(api.operations.update, { slug: "sample", settings })
  await expect(t.mutation(api.orders.create, args)).rejects.toThrow(
    "PAYMENT_DISABLED"
  )
  const order = await t.mutation(api.orders.create, {
    ...args,
    fulfillment: "delivery",
    paymentMethod: "transfer",
    buyerLocation: "Referencia sintética",
  })
  expect(order.totalPrice).toBe(35.5)
  expect(await t.run((ctx) => ctx.db.get("orders", order.id))).toMatchObject({
    totalPrice: 35.5,
    deliveryFee: 25.5,
  })
  await t.run((ctx) =>
    ctx.db.patch("businesses", businessId, {
      operations: { ...settings, manuallyClosed: true },
    })
  )
  await expect(
    t.mutation(api.orders.create, {
      ...args,
      idempotencyKey: "unique-request-key-003",
    })
  ).rejects.toThrow("STORE_CLOSED")
  expect(
    (
      await t.mutation(api.orders.create, {
        ...args,
        fulfillment: "delivery",
        paymentMethod: "transfer",
        buyerLocation: "Referencia sintética",
      })
    ).id
  ).toBe(order.id)
})

test("límites por teléfono y por origen confiable", async () => {
  const { t, args } = await setup(99)
  for (let i = 0; i < 5; i++)
    await t.mutation(api.orders.create, {
      ...args,
      idempotencyKey: `unique-request-key-${i}`,
    })
  await expect(
    t.mutation(api.orders.create, {
      ...args,
      idempotencyKey: "unique-request-key-limit",
    })
  ).rejects.toThrow("RATE_LIMITED")
  for (let i = 0; i < 15; i++)
    await t.mutation(api.orders.create, {
      ...args,
      buyerPhone: `8888${String(i).padStart(4, "0")}`,
      idempotencyKey: `unique-source-key-${i}`,
    })
  await expect(
    t.mutation(api.orders.create, {
      ...args,
      buyerPhone: "88886666",
      idempotencyKey: "unique-source-key-limit",
    })
  ).rejects.toThrow("RATE_LIMITED")
})

test("catálogo permite recorrer más de 100 productos", async () => {
  const { t, businessId } = await setup()
  await t.run(async (ctx) => {
    for (let i = 0; i < 105; i++)
      await ctx.db.insert("products", {
        businessId,
        name: `Producto ${i}`,
        description: "",
        price: i,
        available: true,
      })
  })
  let cursor: string | null = null
  const ids = new Set<string>()
  for (;;) {
    const page: FunctionReturnType<typeof api.products.listForStore> =
      await t.query(api.products.listForStore, {
        slug: "sample",
        paginationOpts: { numItems: 24, cursor },
      })
    page.page.forEach((p) => ids.add(p.id))
    if (page.isDone) break
    cursor = page.continueCursor
  }
  expect(ids.size).toBe(106)
})

test("horarios Nicaragua: apertura inclusiva, cierre exclusivo y día cerrado", () => {
  const settings = {
    manuallyClosed: false,
    pickup: true,
    delivery: true,
    deliveryFee: 0,
    preparationMinutes: 30,
    paymentMethods: ["transfer" as const],
    schedule: [{ day: 1, opens: "08:00", closes: "18:00" }],
  }
  expect(isOpen(settings, Date.parse("2026-12-14T13:59:00Z"))).toBe(false)
  expect(isOpen(settings, Date.parse("2026-12-14T14:00:00Z"))).toBe(true)
  expect(isOpen(settings, Date.parse("2026-12-15T00:00:00Z"))).toBe(false)
  expect(isOpen(settings, Date.parse("2026-12-15T15:00:00Z"))).toBe(false)
})

test("configuración e inventario rechazan modificaciones de otro propietario", async () => {
  const { t, args, productId } = await setup()
  const stranger = t.withIdentity({
    subject: "stranger",
    tokenIdentifier: "stranger",
  })
  await expect(
    stranger.mutation(api.operations.update, {
      slug: args.slug,
      settings: {
        manuallyClosed: true,
        pickup: true,
        delivery: false,
        deliveryFee: 0,
        preparationMinutes: 0,
        paymentMethods: ["transfer"],
        schedule: [],
      },
    })
  ).rejects.toThrow("FORBIDDEN")
  await expect(
    stranger.mutation(api.products.update, {
      slug: args.slug,
      productId,
      name: "Otra cosa",
      description: "",
      price: 0,
      available: true,
      supportsDelivery: true,
      stock: 100,
      clearPhoto: false,
    })
  ).rejects.toThrow("FORBIDDEN")
  expect(await t.run((ctx) => ctx.db.get("products", productId))).toMatchObject(
    { stock: 2, price: 10 }
  )
})

test("configuración rechaza horarios inválidos, tarifas negativas y pagos vacíos", async () => {
  const { owner } = await setup()
  const settings = {
    manuallyClosed: false,
    pickup: true,
    delivery: true,
    deliveryFee: 10,
    preparationMinutes: 20,
    paymentMethods: ["transfer" as const],
    schedule: [],
  }
  for (const invalid of [
    { ...settings, deliveryFee: -1 },
    { ...settings, paymentMethods: [] },
    { ...settings, pickup: false, delivery: false },
    { ...settings, schedule: [{ day: 1, opens: "18:00", closes: "08:00" }] },
  ]) {
    await expect(
      owner.mutation(api.operations.update, {
        slug: "sample",
        settings: invalid,
      })
    ).rejects.toThrow("INVALID_SETTINGS")
  }
})

test("editores antiguos conservan stock; desactivar inventario exige intención explícita", async () => {
  const { t, owner, productId } = await setup(3)
  const args = {
    slug: "sample",
    productId,
    name: "Producto",
    description: "",
    price: 10,
    available: true,
    supportsDelivery: true,
    clearPhoto: false,
  }
  await owner.mutation(api.products.update, args)
  expect(await t.run((ctx) => ctx.db.get("products", productId))).toMatchObject(
    { stock: 3 }
  )
  await owner.mutation(api.products.update, { ...args, clearStock: true })
  expect(
    (await t.run((ctx) => ctx.db.get("products", productId)))?.stock
  ).toBeUndefined()
})

test("el carrito omite identificadores inválidos, ajenos y ocultos sin duplicar productos", async () => {
  const { t, productId, businessId } = await setup()
  const [hidden, foreign] = await t.run(async (ctx) => {
    const other = await ctx.db.insert("businesses", {
      slug: "other",
      name: "Other",
      kind: "food",
      description: "",
      advantages: "",
      scope: "",
      productPitch: "",
      ownerTokenIdentifier: "other",
    })
    const product = { name: "Test", description: "", price: 1 }
    return [
      await ctx.db.insert("products", {
        ...product,
        businessId,
        available: false,
      }),
      await ctx.db.insert("products", {
        ...product,
        businessId: other,
        available: true,
      }),
    ]
  })
  const list = await t.query(api.products.listForCart, {
    slug: "sample",
    productIds: [productId, "invalid", hidden, foreign, productId],
  })
  expect(list.map((item) => item.id)).toEqual([productId])
})

test("guardar un editor abierto antes de la venta conserva las unidades vendidas", async () => {
  const { t, owner, args, productId } = await setup(10)
  const editor = {
    slug: args.slug,
    productId,
    name: "Nombre nuevo",
    description: "",
    price: 10,
    available: true,
    supportsDelivery: true,
    clearPhoto: false,
    stock: 10,
    originalStock: "10",
  }
  await t.mutation(api.orders.create, {
    ...args,
    items: [{ productId, quantity: 3 }],
  })
  expect(await owner.mutation(api.products.update, editor)).toMatchObject({
    name: "Nombre nuevo",
    stock: 7,
  })
  await expect(
    owner.mutation(api.products.update, { ...editor, stock: 20 })
  ).rejects.toThrow("STOCK_CHANGED")
  expect(await t.run((ctx) => ctx.db.get("products", productId))).toMatchObject(
    { stock: 7 }
  )
  expect(
    await t.query(api.businesses.getStoreBySlug, {
      slug: args.slug,
      omitProducts: true,
    })
  ).toMatchObject({ products: [] })
})
