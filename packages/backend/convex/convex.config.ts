import betterAuth from "@convex-dev/better-auth/convex.config"
import aggregate from "@convex-dev/aggregate/convex.config"
import { defineApp } from "convex/server"

const app = defineApp()
app.use(betterAuth)
app.use(aggregate, { name: "orderMetrics" })

export default app
