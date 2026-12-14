import { z } from "zod"

const origin = z.url().pipe(
  z.string().refine((value) => {
    const url = new URL(value)
    return url.protocol === "https:" && url.origin === value
  }, "Debe ser un origen HTTPS sin ruta, credenciales ni parámetros")
)

export const deploymentSchema = z
  .object({
    PUBLIC_WEB_URL: origin,
    PUBLIC_BUSINESS_URL: origin,
    PUBLIC_CONVEX_URL: origin,
    PUBLIC_CONVEX_SITE_URL: origin,
    SITE_URL: origin,
    PUBLIC_PRIVACY_TEXT: z.string().trim().min(40),
    PUBLIC_TERMS_TEXT: z.string().trim().min(40),
    PUBLIC_SUPPORT_URL: z.url().pipe(
      z.string().refine((value) => {
        const url = new URL(value)
        return url.protocol === "https:" && !url.username && !url.password
      })
    ),
  })
  .superRefine((config, ctx) => {
    if (config.PUBLIC_WEB_URL === config.PUBLIC_BUSINESS_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["PUBLIC_BUSINESS_URL"],
        message: "Los dominios de las aplicaciones deben ser distintos",
      })
    }
    if (config.SITE_URL !== config.PUBLIC_BUSINESS_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["SITE_URL"],
        message: "Debe coincidir con el dominio de negocios",
      })
    }
    if (
      !config.PUBLIC_CONVEX_URL.endsWith(".convex.cloud") ||
      config.PUBLIC_CONVEX_SITE_URL !==
        config.PUBLIC_CONVEX_URL.replace(/\.convex\.cloud$/, ".convex.site")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["PUBLIC_CONVEX_URL"],
        message: "Se requiere el par cloud/site del mismo deployment Convex",
      })
    }
  })

export const orderSecret = z.string().trim().min(32)

export function enforceProductionConfig(env, { business = false } = {}) {
  if (env.VERCEL_ENV !== "production") return
  if (business && !orderSecret.safeParse(env.ORDER_SERVER_SECRET).success)
    throw new Error("Configuración operativa incompleta: ORDER_SERVER_SECRET")
  const result = deploymentSchema.safeParse(env)
  if (!result.success) {
    throw new Error(
      `Configuración operativa incompleta: ${result.error.issues.map((issue) => issue.path.join(".")).join(", ")}`
    )
  }
}
