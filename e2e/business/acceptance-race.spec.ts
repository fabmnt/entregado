import type { BrowserContext } from "@playwright/test"
import { expect, test } from "../fixtures"
import {
  createBusiness,
  createProduct,
  createRider,
  makeOwner,
  makeRider,
  registerOwner,
  signIn,
} from "../helpers"

// Explicit opt-in keeps this transaction test away from shared deployments.
const convexUrl = process.env.E2E_CONVEX_URL

test("dos repartidores compiten por el mismo pedido en Convex local", async ({
  page,
  browser,
}) => {
  test.skip(
    !convexUrl,
    "Configura E2E_CONVEX_URL con un deployment local aislado"
  )
  const url = new URL(convexUrl!)
  expect(["localhost", "127.0.0.1"]).toContain(url.hostname)
  await registerOwner(page, makeOwner())
  const business = await createBusiness(page)
  await createProduct(page, business.slug)
  const credentials = [makeRider(), makeRider()]
  for (const rider of credentials) await createRider(page, business.slug, rider)
  await page.goto(`/${business.slug}`)
  await page.getByRole("button", { name: "Agregar" }).click()
  await page.getByRole("link", { name: /Ver pedido/ }).click()
  await page.getByLabel("Tu nombre").fill("Comprador concurrencia")
  await page.getByLabel("Teléfono").fill("88882222")
  await page.getByLabel("Ubicación").fill("Dirección sintética concurrencia")
  await page.getByRole("button", { name: /Hacer pedido/ }).click()
  await expect(page).toHaveURL(/\/order\//)
  const orderId = new URL(page.url()).pathname.split("/").at(-1)!
  await page.goto(`/admin/${business.slug}/sales`)
  await page.getByRole("button", { name: "Confirmar y preparar" }).click()
  await page.getByRole("button", { name: "Marcar listo" }).click()
  const contexts: BrowserContext[] = []
  const tokens: string[] = []
  for (const account of credentials) {
    const context = await browser.newContext()
    contexts.push(context)
    const riderPage = await context.newPage()
    await signIn(riderPage, account)
    await expect(riderPage).toHaveURL(/\/rider$/)
    const response = await context.request.get(
      `${new URL(page.url()).origin}/api/auth/convex/token`
    )
    expect(response.status()).toBe(200)
    const session: { token?: unknown } = await response.json()
    if (typeof session.token !== "string")
      throw new Error("Missing local test token")
    tokens.push(session.token)
  }
  const results = await Promise.all(
    tokens.map(async (token, index) => {
      const response = await contexts[index]!.request.post(
        `${url.origin}/api/mutation`,
        {
          headers: { Authorization: `Bearer ${token}` },
          data: {
            path: "orders:accept",
            format: "convex_encoded_json",
            args: [{ orderId }],
          },
        }
      )
      const result: { status: string; errorMessage?: string } =
        await response.json()
      return { httpStatus: response.status(), ...result }
    })
  )
  expect(results.map((result) => result.status).sort()).toEqual([
    "error",
    "success",
  ])
  expect(
    results.find((result) => result.status === "error")?.errorMessage
  ).toContain("ORDER_NOT_AVAILABLE")
  const boards = await Promise.all(
    tokens.map(async (token, index) => {
      const response = await contexts[index]!.request.post(
        `${url.origin}/api/query`,
        {
          headers: { Authorization: `Bearer ${token}` },
          data: {
            path: "orders:listForRider",
            format: "convex_encoded_json",
            args: [{}],
          },
        }
      )
      const board: {
        value: { current: { id: string; buyerLocation: string } | null }
      } = await response.json()
      return board.value.current
    })
  )
  expect(boards.filter(Boolean)).toHaveLength(1)
  expect(boards.find(Boolean)).toMatchObject({
    id: orderId,
    buyerLocation: "Dirección sintética concurrencia",
  })
  console.log(
    "Convex local, solicitudes simultáneas:",
    JSON.stringify(
      results.map((result) => ({
        httpStatus: result.httpStatus,
        status: result.status,
      }))
    )
  )
  console.log(
    "Lectura posterior: una asignación persistida; datos personales visibles solo al ganador"
  )
  for (const context of contexts) await context.close()
})
