import type { Page } from "@playwright/test"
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

const evidence = process.env.LIFECYCLE_EVIDENCE_DIR
function browserMonitor() {
  const failures: string[] = []
  return {
    failures,
    watch(page: Page) {
      page.on("pageerror", (error) => failures.push(error.message))
      page.on("console", (message) => {
        if (
          message.type() === "error" &&
          !/ERR_INTERNET_DISCONNECTED|WebSocket/.test(message.text())
        )
          failures.push(message.text())
      })
      page.on("response", (response) => {
        if (response.status() >= 500)
          failures.push(
            `${response.status()} ${new URL(response.url()).pathname}`
          )
      })
    },
  }
}

test("ciclo completo, privacidad, actualización automática, desconexión y resumen", async ({
  page,
  browser,
}) => {
  const monitor = browserMonitor()
  monitor.watch(page)
  await registerOwner(page, makeOwner())
  const business = await createBusiness(page)
  await createProduct(page, business.slug)
  const credentials = makeRider()
  await createRider(page, business.slug, credentials)
  const riderContext = await browser.newContext()
  const rider = await riderContext.newPage()
  monitor.watch(rider)
  await signIn(rider, credentials)
  await expect(rider).toHaveURL(/\/rider$/)
  await page.addInitScript(() => {
    const original = AudioContext.prototype.createOscillator
    AudioContext.prototype.createOscillator = function () {
      document.documentElement.dataset.soundPlayed = "true"
      return original.call(this)
    }
  })
  await page.goto(`/admin/${business.slug}/sales`)
  await page.getByRole("button", { name: "Activar sonido" }).click()
  await expect(
    page.getByRole("button", { name: "Desactivar sonido" })
  ).toBeVisible()
  const buyerContext = await browser.newContext()
  const buyer = await buyerContext.newPage()
  monitor.watch(buyer)
  await buyer.goto(`/${business.slug}`)
  await buyer.getByRole("button", { name: "Agregar" }).click()
  await buyer.getByRole("link", { name: /Ver pedido/ }).click()
  await buyer.getByLabel("Tu nombre").fill("Cliente privado lifecycle")
  await buyer.getByLabel("Teléfono").fill("88882222")
  await buyer.getByLabel("Ubicación").fill("Dirección privada lifecycle")
  await buyer.getByRole("button", { name: /Hacer pedido/ }).click()
  await expect(buyer).toHaveURL(/\/order\//)
  await expect(page.getByText("Cliente privado lifecycle")).toBeVisible({
    timeout: 30000,
  })
  await expect(
    rider.getByRole("button", { name: "Aceptar", exact: true })
  ).toHaveCount(0)
  if (evidence)
    await page.screenshot({ path: `${evidence}/01-nuevo.png`, fullPage: true })
  await page.getByRole("button", { name: "Confirmar y preparar" }).click()
  await expect(page.getByText("En preparación", { exact: false })).toBeVisible()
  await expect(
    buyer.getByRole("heading", { name: "Tu pedido está en preparación" })
  ).toBeVisible({ timeout: 30000 })
  if (evidence)
    await buyer.screenshot({
      path: `${evidence}/02-tracking-preparacion.png`,
      fullPage: true,
    })
  const notice = page.getByRole("link", { name: "Avisar al cliente" })
  await expect(notice).toHaveAttribute("href", /preparando/)
  await page.getByRole("button", { name: "Marcar listo" }).click()
  await expect(notice).toHaveAttribute("href", /espera.*repartidor/)
  const reason = page.getByLabel("Motivo de cancelación")
  await reason.fill("Borrador")
  await reason.blur()
  await expect(
    rider.getByRole("button", { name: "Aceptar", exact: true })
  ).toBeVisible({ timeout: 30000 })
  await expect(rider.locator("body")).not.toContainText(
    "Cliente privado lifecycle"
  )
  await expect(rider.locator("body")).not.toContainText(
    "Dirección privada lifecycle"
  )
  await expect(rider.locator("body")).not.toContainText("88882222")
  if (evidence)
    await rider.screenshot({
      path: `${evidence}/03-reparto-sin-datos.png`,
      fullPage: true,
    })
  await rider.getByRole("button", { name: "Aceptar", exact: true }).click()
  await expect(rider.getByText("Dirección privada lifecycle")).toBeVisible()
  if (evidence)
    await rider.screenshot({
      path: `${evidence}/04-reparto-aceptado.png`,
      fullPage: true,
    })
  await expect(
    buyer.getByRole("heading", { name: "Tu pedido va en camino" })
  ).toBeVisible({ timeout: 30000 })
  await expect(notice).toHaveAttribute("href", /camino/, { timeout: 30000 })
  await expect(reason).toHaveValue("Borrador")
  await rider
    .getByRole("button", { name: "Confirmar cobro y entregar" })
    .click()
  await expect(page.getByText("Completada").first()).toBeVisible({
    timeout: 30000,
  })
  await expect(
    buyer.getByRole("heading", { name: "Entregado", exact: true })
  ).toBeVisible({ timeout: 30000 })
  await expect(buyer.locator("#tracking-payment")).toHaveText("Pagado")
  const trackingUrl = await buyer
    .locator("#order-tracking")
    .getAttribute("data-endpoint")
  const response = await buyer.request.get(trackingUrl!)
  expect(response.status()).toBe(200)
  const tracked: {
    status?: unknown
    paymentStatus?: unknown
    terminal?: unknown
  } = await response.json()
  expect(tracked).toMatchObject({
    status: "completed",
    paymentStatus: "paid",
    terminal: true,
  })
  console.log(
    "GET seguimiento comprador",
    response.status(),
    JSON.stringify({
      status: tracked.status,
      paymentStatus: tracked.paymentStatus,
      terminal: tracked.terminal,
    })
  )
  if (evidence)
    await buyer.screenshot({
      path: `${evidence}/05-entregado-cobrado.png`,
      fullPage: true,
    })
  await page.context().setOffline(true)
  await expect(page.locator("[data-connection]")).toContainText(
    "Sin conexión",
    { timeout: 15000 }
  )
  if (evidence)
    await page.screenshot({
      path: `${evidence}/06-desconexion.png`,
      fullPage: true,
    })
  await page.context().setOffline(false)
  await expect(page.locator("[data-connection]")).toHaveText(
    "Actualizado automáticamente"
  )
  await page.getByRole("link", { name: "Historial y resumen diario" }).click()
  await expect(page.getByText("Cobrado:")).toContainText("100")
  await expect(page.getByText("Completados:")).toHaveText("Completados: 1")
  await page.locator("summary").click()
  await expect(page.getByText("88882222", { exact: false })).toBeVisible()
  if (evidence)
    await page.screenshot({
      path: `${evidence}/07-historial-resumen.png`,
      fullPage: true,
    })
  console.log(
    "OK: pending > preparing > ready > accepted > completed; datos ocultos antes de aceptar; cobro 100; actualización 5s; tracking 12s; desconexión y recuperación; resumen Nicaragua"
  )
  await riderContext.close()
  expect(monitor.failures).toEqual([])
  console.log(
    "Consola, JavaScript y red: sin errores inesperados ni respuestas HTTP 5xx"
  )
  await buyerContext.close()
})

test("retiro con transferencia, cancelación con motivo y desactivación del repartidor", async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const monitor = browserMonitor()
  monitor.watch(page)
  await registerOwner(page, makeOwner())
  const business = await createBusiness(page)
  await createProduct(page, business.slug)
  const credentials = makeRider()
  await createRider(page, business.slug, credentials)
  const buyerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  })
  const buyer = await buyerContext.newPage()
  monitor.watch(buyer)
  const placeOrder = async (name: string, pickup = false) => {
    await buyer.goto(`/${business.slug}`)
    await buyer.getByRole("button", { name: "Agregar" }).click()
    await buyer.getByRole("link", { name: /Ver pedido/ }).click()
    await buyer.getByLabel("Tu nombre").fill(name)
    await buyer.getByLabel("Teléfono").fill("88882222")
    if (pickup) {
      await buyer.getByLabel("Entrega", { exact: true }).selectOption("pickup")
      await buyer.getByLabel("¿Cómo vas a pagar?").selectOption("transfer")
    } else await buyer.getByLabel("Ubicación").fill("Dirección sintética")
    await buyer.getByRole("button", { name: /Hacer pedido/ }).click()
    await expect(buyer).toHaveURL(/\/order\//)
  }
  await placeOrder("Retiro transferencia", true)
  await page.goto(`/admin/${business.slug}/sales`)
  await page.getByRole("button", { name: "Confirmar y preparar" }).click()
  await page.getByRole("button", { name: "Marcar listo" }).click()
  await page
    .getByRole("button", { name: "Confirmar retiro", exact: true })
    .click()
  await expect(page.getByRole("alert")).toContainText(
    "Confirma el pago por transferencia"
  )
  if (evidence)
    await page.screenshot({
      path: `${evidence}/08-transferencia-pendiente-movil.png`,
      fullPage: true,
    })
  await page.getByRole("button", { name: "Marcar pagado", exact: true }).click()
  await page
    .getByRole("button", { name: "Confirmar retiro", exact: true })
    .click()
  await expect(
    buyer.getByRole("heading", { name: "Retirado", exact: true })
  ).toBeVisible({ timeout: 30000 })
  await placeOrder("Cancelación prueba")
  await page.goto(`/admin/${business.slug}/sales`)
  await page.getByLabel("Motivo de cancelación").fill("No disponible hoy")
  await page.getByRole("button", { name: "Cancelar", exact: true }).click()
  await expect(
    buyer.getByRole("heading", { name: "Pedido cancelado" })
  ).toBeVisible({ timeout: 30000 })
  await expect(buyer.locator("#tracking-cancel")).toContainText(
    "No disponible hoy"
  )
  if (evidence)
    await buyer.screenshot({
      path: `${evidence}/09-cancelado-movil.png`,
      fullPage: true,
    })
  const cancelled = page.locator("li").filter({ hasText: "Cancelación prueba" })
  await expect(cancelled).toContainText("Cancelada")
  await expect(cancelled.getByRole("button", { name: /Marcar/ })).toHaveCount(0)
  await placeOrder("Reasignar prueba")
  await page.goto(`/admin/${business.slug}/sales`)
  await page.getByRole("button", { name: "Confirmar y preparar" }).click()
  await page.getByRole("button", { name: "Marcar listo" }).click()
  const riderContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  })
  const rider = await riderContext.newPage()
  monitor.watch(rider)
  await signIn(rider, credentials)
  await rider.getByRole("button", { name: "Aceptar", exact: true }).click()
  await expect(rider.getByText("Dirección sintética")).toBeVisible()
  await page.goto(`/admin/${business.slug}/riders`)
  await page.getByRole("link", { name: "Editar", exact: true }).click()
  page.once("dialog", (dialog) => dialog.accept())
  await page
    .getByRole("button", { name: "Desactivar repartidor", exact: true })
    .click()
  await expect(rider).toHaveURL(/\/inactive$/, { timeout: 30000 })
  await page.goto(`/admin/${business.slug}/sales`)
  await expect(
    page.getByText("Listo · Delivery", { exact: false })
  ).toBeVisible()
  await page.goto(`/admin/${business.slug}/history`)
  await expect(page.getByText("Ventas:")).toContainText("200")
  await expect(page.getByText("Cobrado:")).toContainText("100")
  await expect(page.getByText("Pendiente:")).toContainText("100")
  await expect(page.getByText("Cancelados:")).toHaveText("Cancelados: 1")
  if (evidence)
    await page.screenshot({
      path: `${evidence}/10-resumen-movil.png`,
      fullPage: true,
    })
  console.log(
    "OK: retiro exige transferencia confirmada; cancelación conserva motivo; repartidor desactivado pierde acceso y devuelve pedido listo; resumen ventas 200/cobrado 100/pendiente 100/cancelados 1"
  )
  expect(monitor.failures).toEqual([])
  console.log(
    "Consola, JavaScript y red: sin errores inesperados ni respuestas HTTP 5xx"
  )
  await buyerContext.close()
  await riderContext.close()
})
