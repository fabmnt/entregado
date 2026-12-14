import { deploymentSchema, orderSecret } from "./config.mjs"
const result = deploymentSchema
  .safeExtend({ ORDER_SERVER_SECRET: orderSecret })
  .safeParse(process.env)
if (!result.success) {
  // Only field names and fixed schema messages, never supplied values.
  for (const issue of result.error.issues)
    console.error(`${issue.path.join(".")}: ${issue.code}`)
  process.exitCode = 1
} else console.log("Configuración operativa válida")
