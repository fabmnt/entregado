import { test } from "node:test"
import assert from "node:assert/strict"
import { deploymentSchema } from "./config.mjs"
const valid = {
  PUBLIC_WEB_URL: "https://directory.example.test",
  PUBLIC_BUSINESS_URL: "https://shops.example.test",
  SITE_URL: "https://shops.example.test",
  PUBLIC_CONVEX_URL: "https://synthetic.convex.cloud",
  PUBLIC_CONVEX_SITE_URL: "https://synthetic.convex.site",
  PUBLIC_PRIVACY_TEXT:
    "Contenido sintético para probar la configuración de privacidad.",
  PUBLIC_TERMS_TEXT:
    "Contenido sintético para probar la configuración de términos.",
  PUBLIC_SUPPORT_URL: "https://support.example.test/help",
}
test("acepta configuración coherente", () =>
  assert.ok(deploymentSchema.safeParse(valid).success))
for (const [field, value] of [
  ["SITE_URL", "https://wrong.example.test"],
  ["PUBLIC_BUSINESS_URL", valid.PUBLIC_WEB_URL],
  ["PUBLIC_WEB_URL", "https://user:password@example.test"],
  ["PUBLIC_WEB_URL", "http://example.test"],
  ["PUBLIC_CONVEX_SITE_URL", "https://other.convex.site"],
  ["PUBLIC_SUPPORT_URL", "javascript:alert(1)"],
  ["PUBLIC_PRIVACY_TEXT", ""],
])
  test(`rechaza ${field}: ${value}`, () =>
    assert.equal(
      deploymentSchema.safeParse({ ...valid, [field]: value }).success,
      false
    ))

test("producción exige configuración y desarrollo sigue disponible", async () => {
  const { enforceProductionConfig } = await import("./config.mjs")
  assert.doesNotThrow(() => enforceProductionConfig({}))
  assert.throws(
    () => enforceProductionConfig({ VERCEL_ENV: "production" }),
    /Configuración operativa incompleta/
  )
  assert.doesNotThrow(() =>
    enforceProductionConfig({ ...valid, VERCEL_ENV: "production" })
  )
})

for (const field of [
  "PUBLIC_WEB_URL",
  "PUBLIC_CONVEX_URL",
  "PUBLIC_SUPPORT_URL",
]) {
  test(`URL malformada en ${field} produce resultado inválido sin lanzar excepción`, () => {
    assert.equal(
      deploymentSchema.safeParse({ ...valid, [field]: "invalid" }).success,
      false
    )
  })
}

test("solo la tienda necesita la clave de pedidos en producción", async () => {
  const { enforceProductionConfig } = await import("./config.mjs")
  const env = { ...valid, VERCEL_ENV: "production" }
  assert.throws(
    () => enforceProductionConfig(env, { business: true }),
    /ORDER_SERVER_SECRET/
  )
  assert.doesNotThrow(() =>
    enforceProductionConfig(
      { ...env, ORDER_SERVER_SECRET: "x".repeat(32) },
      { business: true }
    )
  )
})
