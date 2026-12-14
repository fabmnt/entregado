import { test, expect } from "./fixtures"

export function operationalPages() {
  test("información pública, navegación y salud sin sesión", async ({
    page,
    request,
  }, testInfo) => {
    for (const [path, title] of [
      ["privacidad", "Privacidad"],
      ["terminos", "Términos"],
      ["soporte", "Soporte"],
    ]) {
      await page.goto(`/${path}`)
      await expect(
        page.getByRole("heading", { name: title, exact: true })
      ).toBeVisible()
      await expect(
        page.getByRole("navigation", { name: "Información y ayuda" })
      ).toBeVisible()
      await expect(page.locator("main")).toContainText(
        /pendiente|todavía no está configurado/
      )
      if (process.env.OPS_EVIDENCE_DIR) {
        await page.screenshot({
          path: `${process.env.OPS_EVIDENCE_DIR}/${testInfo.project.name}-${path}.png`,
          fullPage: true,
        })
      }
    }
    const response = await request.get("/api/health")
    expect(response.status()).toBe(200)
    expect(response.headers()["cache-control"]).toBe("no-store")
    expect(await response.json()).toEqual({ status: "ok" })
  })
}
