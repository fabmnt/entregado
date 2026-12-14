import { ConvexError, v } from "convex/values"
import { authComponent } from "./auth"
import type { Doc, Id } from "./_generated/dataModel"
import type { MutationCtx, QueryCtx } from "./_generated/server"
import { query } from "./_generated/server"
import { userKind } from "./schema"

export const signedInUser = v.object({
  tokenIdentifier: v.string(),
  email: v.string(),
  name: v.string(),
  kind: userKind,
  profileId: v.union(v.id("users"), v.null()),
  businessId: v.union(v.id("businesses"), v.null()),
  active: v.boolean(),
})

export type SignedInUser = {
  tokenIdentifier: string
  email: string
  name: string
  kind: "admin" | "business_owner" | "rider"
  profileId: Id<"users"> | null
  businessId: Id<"businesses"> | null
  active: boolean
}

export function isActiveProfile(row: Doc<"users"> | null | undefined): boolean {
  return row?.active !== false
}

export async function getSignedInUser(
  ctx: QueryCtx | MutationCtx
): Promise<SignedInUser | null> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity) {
    return null
  }

  const user = await authComponent.safeGetAuthUser(ctx)
  if (!user?.email) {
    return null
  }

  const profile = await ctx.db
    .query("users")
    .withIndex("by_auth_user", (q) => q.eq("authUserId", user._id))
    .unique()

  if (
    !profile ||
    (profile.kind !== "rider" &&
      (profile.active === false || !user.emailVerified))
  )
    return null

  // Riders are renamed from the business panel, so their profile name is the
  // source of truth; owners keep the name from sign-up.
  const name =
    profile?.kind === "rider" && profile.name
      ? profile.name
      : (user.name ?? profile?.name ?? "")

  return {
    tokenIdentifier: identity.tokenIdentifier,
    email: user.email,
    name,
    kind: profile?.kind ?? "business_owner",
    profileId: profile?._id ?? null,
    businessId: profile?.businessId ?? null,
    active: isActiveProfile(profile),
  }
}

export async function requireSignedInUser(
  ctx: QueryCtx | MutationCtx
): Promise<SignedInUser> {
  const user = await getSignedInUser(ctx)
  if (!user) {
    throw new ConvexError("UNAUTHENTICATED")
  }
  return user
}

export const getCurrentUser = query({
  args: {},
  returns: v.union(signedInUser, v.null()),
  handler: async (ctx) => {
    return await getSignedInUser(ctx)
  },
})
