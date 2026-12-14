import betterAuth from "@convex-dev/better-auth/convex.config"
import aggregate from "@convex-dev/aggregate/convex.config"
import rateLimiter from "@convex-dev/rate-limiter/convex.config"
import { v } from "convex/values"
import { defineApp } from "convex/server"

const app = defineApp({ env: { ORDER_SERVER_SECRET: v.optional(v.string()) } })
app.use(betterAuth)
app.use(aggregate, { name: "orderMetrics" })
app.use(rateLimiter)

export default app
