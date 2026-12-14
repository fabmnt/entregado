import type { APIRoute } from "astro"

// Liveness only: no credentials, user data, or dependency details.
export const GET: APIRoute = () =>
  new Response(JSON.stringify({ status: "ok" }), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  })
