import { defineMiddleware } from "astro:middleware"

export const onRequest = defineMiddleware(async (_context, next) => {
  try {
    const response = await next()
    if (response.status >= 500) {
      console.error(
        JSON.stringify({
          event: "request_failed",
          app: "web",
          status: response.status,
        })
      )
    }
    return response
  } catch {
    // Never serialize errors, URLs, headers, request bodies or session details.
    console.error(
      JSON.stringify({ event: "request_failed", app: "web", status: 500 })
    )
    return new Response("Servicio temporalmente no disponible", { status: 500 })
  }
})
