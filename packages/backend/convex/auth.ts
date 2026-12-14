import {
  createClient,
  type AuthFunctions,
  type GenericCtx,
} from "@convex-dev/better-auth"
import { convex } from "@convex-dev/better-auth/plugins"
import { APIError } from "better-auth/api"
import { sendAccountEmail, isBetaEmailAllowed } from "./accountPolicy"
import { betterAuth } from "better-auth/minimal"
import { components, internal } from "./_generated/api"
import type { DataModel } from "./_generated/dataModel"
import { internalQuery, internalMutation } from "./_generated/server"
import { v } from "convex/values"
import authConfig from "./auth.config"

const authFunctions: AuthFunctions = internal.auth

export const authComponent = createClient<DataModel>(components.betterAuth, {
  authFunctions,
  triggers: {
    user: {
      onCreate: async (ctx, doc) => {
        await ctx.db.insert("users", {
          authUserId: doc._id,
          kind: "business_owner",
        })
      },
      onDelete: async (ctx, doc) => {
        const profile = await ctx.db
          .query("users")
          .withIndex("by_auth_user", (q) => q.eq("authUserId", doc._id))
          .unique()
        if (profile) {
          await ctx.db.delete("users", profile._id)
        }
      },
    },
  },
})

export const createAuth = (
  ctx: GenericCtx<DataModel>,
  provisionRider = false
) => {
  return betterAuth({
    appName: "Entregado",
    baseURL: process.env.SITE_URL!,
    trustedOrigins: [process.env.SITE_URL!],
    secret: process.env.BETTER_AUTH_SECRET,
    database: authComponent.adapter(ctx),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        const profile = await ctx.runQuery(internal.auth.accountProfile, {
          authUserId: user.id,
        })
        if (profile && profile.kind !== "rider")
          await sendAccountEmail(user.email, url, "Recuperar contraseña")
      },
    },
    emailVerification: {
      sendOnSignUp: !provisionRider,
      sendVerificationEmail: async ({ user, url }) => {
        await sendAccountEmail(user.email, url, "Verificar correo")
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!provisionRider && !isBetaEmailAllowed(user.email)) {
              throw new APIError("FORBIDDEN", {
                message: "Registro disponible solo por invitación",
              })
            }
            return { data: user }
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const user = await ctx.runQuery(
              components.betterAuth.adapter.findOne,
              {
                model: "user",
                where: [{ field: "_id", value: session.userId }],
              }
            )
            const profile = await ctx.runQuery(internal.auth.accountProfile, {
              authUserId: session.userId,
            })
            if (
              !profile ||
              profile.active === false ||
              (profile.kind !== "rider" && !user?.emailVerified)
            ) {
              throw new APIError("FORBIDDEN", {
                message: "Verifica tu correo antes de entrar",
              })
            }
            return { data: session }
          },
        },
      },
    },
    plugins: [convex({ authConfig })],
  })
}

export const { onCreate, onUpdate, onDelete } = authComponent.triggersApi()

export const accountProfile = internalQuery({
  args: { authUserId: v.string() },
  handler: (ctx, args) =>
    ctx.db
      .query("users")
      .withIndex("by_auth_user", (q) => q.eq("authUserId", args.authUserId))
      .unique(),
})

// Only deployment operators can invoke internal functions. No public bootstrap.
export const provisionAdmin = internalMutation({
  args: { authUserId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", value: args.authUserId }],
    })
    if (!user?.emailVerified) throw new Error("VERIFIED_ACCOUNT_REQUIRED")
    const profile = await ctx.db
      .query("users")
      .withIndex("by_auth_user", (q) => q.eq("authUserId", args.authUserId))
      .unique()
    if (!profile || profile.kind === "rider")
      throw new Error("OWNER_ACCOUNT_REQUIRED")
    await ctx.db.patch("users", profile._id, { kind: "admin" })
    return null
  },
})
