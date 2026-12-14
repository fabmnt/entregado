import { ConvexError, v } from "convex/values"
import { z } from "zod"
import { mutation } from "./_generated/server"
import { requireManagedBusiness } from "./access"
import { operationSettings } from "./schema"

export const DEFAULT_OPERATIONS = {
  manuallyClosed: false,
  pickup: true,
  delivery: true,
  deliveryFee: 0,
  preparationMinutes: 30,
  paymentMethods: ["cash_on_delivery", "transfer"] as const,
  schedule: [],
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const settingsSchema = z
  .object({
    manuallyClosed: z.boolean(),
    pickup: z.boolean(),
    delivery: z.boolean(),
    deliveryFee: z.number().finite().min(0).max(100000),
    preparationMinutes: z.number().int().min(0).max(1440),
    paymentMethods: z
      .array(z.enum(["cash_on_delivery", "transfer"]))
      .min(1)
      .max(2),
    schedule: z
      .array(
        z.object({
          day: z.number().int().min(0).max(6),
          opens: time,
          closes: time,
        })
      )
      .max(7),
  })
  .refine((s) => s.pickup || s.delivery)
  .refine(
    (s) => new Set(s.schedule.map((d) => d.day)).size === s.schedule.length
  )
  .refine((s) => s.schedule.every((d) => d.opens < d.closes))

export { isBusinessOpen as isOpen } from "@entregado/utils"

export const update = mutation({
  args: { slug: v.string(), settings: operationSettings },
  returns: v.null(),
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const parsed = settingsSchema.safeParse(args.settings)
    if (!parsed.success) throw new ConvexError("INVALID_SETTINGS")
    await ctx.db.patch("businesses", business._id, { operations: parsed.data })
    return null
  },
})
