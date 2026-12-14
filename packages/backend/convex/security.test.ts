/// <reference types="vite/client" />
import { convexTest } from "convex-test"
import betterAuthTest from "@convex-dev/better-auth/test"
import { beforeEach, afterEach, expect, test, vi } from "vitest"
import { api, internal, components } from "./_generated/api"
import { createAuth } from "./auth"
import schema from "./schema"
const modules = import.meta.glob("./**/*.ts")
const emails: { to: string[]; text: string }[] = []
function setup() {
  const t = convexTest(schema, modules)
  betterAuthTest.register(t)
  return t
}
beforeEach(() => {
  vi.stubEnv("SITE_URL", "http://localhost:4322")
  vi.stubEnv(
    "BETTER_AUTH_SECRET",
    "test-secret-at-least-thirty-two-characters-long"
  )
  vi.stubEnv("BETA_ALLOWED_EMAILS", "owner@example.com,other@example.com")
  vi.stubEnv("RESEND_API_KEY", "synthetic-test-key")
  vi.stubEnv("AUTH_EMAIL_FROM", "test@example.com")
  emails.length = 0
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      emails.push(JSON.parse(init.body))
      return new Response("{}", { status: 200 })
    })
  )
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
const body = {
  name: "Owner",
  email: "owner@example.com",
  password: "Password123!",
}

test("beta blocks direct signup and first invited account is never admin", async () => {
  const t = setup()
  await expect(
    t.action((ctx) =>
      createAuth(ctx).api.signUpEmail({
        body: { ...body, email: "blocked@example.com" },
      })
    )
  ).rejects.toThrow()
  await t.action((ctx) => createAuth(ctx).api.signUpEmail({ body }))
  const profiles = await t.run((ctx) => ctx.db.query("users").collect())
  expect(profiles).toHaveLength(1)
  expect(profiles[0].kind).toBe("business_owner")
  expect(emails).toHaveLength(1)
  console.log(
    "Beta: direct signup rejected; first account persisted as business_owner; verification captured locally"
  )
})

test("owner verification, password reset, single use and private provisioning", async () => {
  const t = setup()
  const created = await t.action((ctx) =>
    createAuth(ctx).api.signUpEmail({ body })
  )
  await expect(
    t.action((ctx) => createAuth(ctx).api.signInEmail({ body }))
  ).rejects.toThrow()
  await expect(
    t.mutation(internal.auth.provisionAdmin, { authUserId: created.user.id })
  ).rejects.toThrow("VERIFIED_ACCOUNT_REQUIRED")
  const verification = new URL(emails[0].text.split(": ")[1]).searchParams.get(
    "token"
  )!
  await t.action((ctx) =>
    createAuth(ctx).api.verifyEmail({ query: { token: verification } })
  )
  await t.action((ctx) => createAuth(ctx).api.signInEmail({ body }))
  await t.action((ctx) =>
    createAuth(ctx).api.requestPasswordReset({
      body: {
        email: body.email,
        redirectTo: "http://localhost:4322/reset-password",
      },
    })
  )
  const resetUrl = new URL(emails[emails.length - 1].text.split(": ")[1])
  const token = resetUrl.pathname.split("/").slice(-1)[0]
  await t.action((ctx) =>
    createAuth(ctx).api.resetPassword({
      body: { token, newPassword: "ChangedPassword123!" },
    })
  )
  await expect(
    t.action((ctx) =>
      createAuth(ctx).api.resetPassword({
        body: { token, newPassword: "AnotherPassword123!" },
      })
    )
  ).rejects.toThrow()
  await expect(
    t.action((ctx) => createAuth(ctx).api.signInEmail({ body }))
  ).rejects.toThrow()
  await t.action((ctx) =>
    createAuth(ctx).api.signInEmail({
      body: { ...body, password: "ChangedPassword123!" },
    })
  )
  await t.mutation(internal.auth.provisionAdmin, {
    authUserId: created.user.id,
  })
  expect(
    (
      await t.query(internal.auth.accountProfile, {
        authUserId: created.user.id,
      })
    )?.kind
  ).toBe("admin")
  console.log(
    "Owner: unverified login denied; verified login accepted; reset changes password, rejects replay and old password; private admin persisted"
  )
})

async function seed(
  t: ReturnType<typeof setup>,
  email: string,
  kind: "business_owner" | "rider" = "business_owner"
) {
  const user = await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "user",
      data: {
        email,
        emailVerified: true,
        name: email,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    },
  })
  const id = String(user._id)
  await t.run((ctx) => ctx.db.insert("users", { authUserId: id, kind }))
  const session = await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "session",
      data: {
        userId: id,
        token: `session-${id}`,
        expiresAt: Date.now() + 86400000,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    },
  })
  return t.withIdentity({
    sessionId: String(session._id),
    subject: id,
    tokenIdentifier: `test|${id}`,
  })
}

test("business and file isolation includes riders, anonymous callers and persisted denial", async () => {
  const t = setup()
  const owner = await seed(t, "owner@example.com")
  const other = await seed(t, "other@example.com")
  const rider = await seed(t, "rider@example.com", "rider")
  const business = {
    slug: "shop",
    name: "Shop",
    kind: "food" as const,
    description: "",
    advantages: "",
    scope: "",
    productPitch: "",
    whatsapp: "+50588888888",
  }
  for (const slug of [
    "account-help",
    "reset-password",
    "inactive",
    "privacidad",
    "soporte",
    "terminos",
  ]) {
    await expect(
      owner.mutation(api.businesses.create, { ...business, slug })
    ).rejects.toThrow("SLUG_RESERVED")
  }
  await owner.mutation(api.businesses.create, business)
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ZkAAAAASUVORK5CYII="
    ),
    (c) => c.charCodeAt(0)
  ).buffer
  const storageId = await owner.action(api.files.upload, {
    bytes: png,
    contentType: "image/png",
  })
  const product = {
    slug: "shop",
    name: "Product",
    description: "",
    price: 1,
    available: true,
    supportsDelivery: true,
    photoStorageId: storageId,
  }
  const savedProduct = await owner.mutation(api.products.create, product)
  await expect(other.mutation(api.products.create, product)).rejects.toThrow(
    "FORBIDDEN"
  )
  await other.mutation(api.businesses.create, {
    ...business,
    slug: "other-shop",
  })
  await expect(
    other.mutation(api.products.create, { ...product, slug: "other-shop" })
  ).rejects.toThrow("FORBIDDEN")
  await expect(
    other.mutation(api.files.deleteIfUnreferenced, { storageId })
  ).rejects.toThrow("FORBIDDEN")
  await expect(
    rider.action(api.files.upload, { bytes: png, contentType: "image/png" })
  ).rejects.toThrow("FORBIDDEN")
  await expect(
    t.action(api.files.upload, { bytes: png, contentType: "image/png" })
  ).rejects.toThrow("UNAUTHENTICATED")
  await expect(
    owner.action(api.files.upload, { bytes: png, contentType: "image/jpeg" })
  ).rejects.toThrow("INVALID_IMAGE")
  await expect(
    owner.action(api.files.upload, {
      bytes: (() => {
        const large = new Uint8Array(2 * 1024 * 1024 + 1)
        large.set(new Uint8Array(png))
        return large.buffer
      })(),
      contentType: "image/png",
    })
  ).rejects.toThrow("INVALID_IMAGE")
  expect(await t.run((ctx) => ctx.db.query("products").collect())).toHaveLength(
    1
  )
  expect(
    await t.run(async (ctx) => (await ctx.storage.get(storageId)) !== null)
  ).toBe(true)
  await owner.mutation(api.files.deleteIfUnreferenced, { storageId })
  expect(
    await t.run(async (ctx) => (await ctx.storage.get(storageId)) !== null)
  ).toBe(true)
  await owner.mutation(api.products.remove, {
    slug: "shop",
    productId: savedProduct.id,
  })
  expect(
    await t.run(async (ctx) => (await ctx.storage.get(storageId)) === null)
  ).toBe(true)
  expect(
    await t.run((ctx) => ctx.db.query("fileOwners").collect())
  ).toHaveLength(0)
  console.log(
    "Isolation: other owner/rider/anonymous denied; format and size rejected; product count=1 and original image still exists"
  )
})

test("managed rider signup bypasses owner invitation and verification without granting manager access", async () => {
  const t = setup()
  const owner = await seed(t, "owner@example.com")
  await owner.mutation(api.businesses.create, {
    slug: "riders-shop",
    name: "Shop",
    kind: "food",
    description: "",
    advantages: "",
    scope: "",
    productPitch: "",
    whatsapp: "+50588888888",
  })
  const rider = await owner.mutation(api.riders.create, {
    slug: "riders-shop",
    name: "Rider",
    email: "uninvited-rider@example.com",
    password: "RiderPassword123!",
  })
  expect(rider.active).toBe(true)
  const login = await t.action((ctx) =>
    createAuth(ctx).api.signInEmail({
      body: {
        email: "uninvited-rider@example.com",
        password: "RiderPassword123!",
      },
    })
  )
  expect(login.user.emailVerified).toBe(false)
  expect(emails).toHaveLength(0)
  await t.action((ctx) =>
    createAuth(ctx).api.requestPasswordReset({
      body: { email: "uninvited-rider@example.com" },
    })
  )
  expect(emails).toHaveLength(0)
  await owner.mutation(api.riders.setActive, {
    slug: "riders-shop",
    riderId: rider.id,
    active: false,
  })
  await expect(
    t.action((ctx) =>
      createAuth(ctx).api.signInEmail({
        body: {
          email: "uninvited-rider@example.com",
          password: "RiderPassword123!",
        },
      })
    )
  ).rejects.toThrow()
  console.log(
    "Rider: created privately outside allowlist, login without owner verification accepted, owner reset not sent; inactive login denied"
  )
})

test("HTTP registration enforces beta and never accepts an injected role", async () => {
  const t = setup()
  const blocked = await t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:4322",
    },
    body: JSON.stringify({
      ...body,
      email: "blocked@example.com",
      role: "admin",
    }),
  })
  // Better Auth masks rejected HTTP signups to prevent account enumeration.
  expect(blocked.status).toBe(200)
  expect(blocked.headers.get("set-cookie") ?? "").not.toMatch(
    /session_token=[^;]+/
  )
  expect(await blocked.json()).toMatchObject({ token: null })
  expect(emails).toHaveLength(0)
  const account = await t.query(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: "blocked@example.com" }],
  })
  expect(account).toBeNull()
  expect(await t.run((ctx) => ctx.db.query("users").collect())).toHaveLength(0)
  console.log(
    `HTTP POST /api/auth/sign-up/email with blocked email and role=admin: ${blocked.status}; persisted users=0`
  )
})

test("invited HTTP signup ignores roles and follows the emailed verification link", async () => {
  const t = setup()
  const origin = "http://localhost:4322"
  const response = await t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({
      ...body,
      role: "admin",
      callbackURL: origin + "/login",
    }),
  })
  expect(response.status).toBe(200)
  const link = new URL(emails[0].text.split(": ")[1])
  expect(link.origin).toBe(origin)
  const verified = await t.fetch(link.pathname + link.search)
  expect(verified.headers.get("location")).toBe(origin + "/login")
  const profiles = await t.run((ctx) => ctx.db.query("users").collect())
  expect(profiles.map((profile) => profile.kind)).toEqual(["business_owner"])
})
