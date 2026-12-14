import { ConvexError, v } from "convex/values"
import type { Id } from "./_generated/dataModel"
import {
  action,
  internalQuery,
  internalMutation,
  mutation,
  type MutationCtx,
} from "./_generated/server"
import { internal } from "./_generated/api"
import { requireSignedInUser } from "./identity"

export async function deleteStorageIfUnreferenced(
  ctx: MutationCtx,
  storageId: Id<"_storage">
): Promise<void> {
  const business = await ctx.db
    .query("businesses")
    .withIndex("by_logoStorageId", (q) => q.eq("logoStorageId", storageId))
    .first()
  if (business) {
    return
  }

  const product = await ctx.db
    .query("products")
    .withIndex("by_photoStorageId", (q) => q.eq("photoStorageId", storageId))
    .first()
  if (product) {
    return
  }

  await ctx.storage.delete(storageId)
  const owner = await ctx.db
    .query("fileOwners")
    .withIndex("by_storageId", (q) => q.eq("storageId", storageId))
    .unique()
  if (owner) await ctx.db.delete("fileOwners", owner._id)
}

const MAX_IMAGE_BYTES = 2 * 1024 * 1024

export const recordUpload = internalMutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireSignedInUser(ctx)
    if (user.kind === "rider") throw new ConvexError("FORBIDDEN")
    await ctx.db.insert("fileOwners", {
      storageId: args.storageId,
      tokenIdentifier: user.tokenIdentifier,
    })
    return null
  },
})

export const upload = action({
  args: { bytes: v.bytes(), contentType: v.string() },
  returns: v.id("_storage"),
  handler: async (ctx, args) => {
    const bytes = new Uint8Array(args.bytes)
    const valid =
      (args.contentType === "image/png" &&
        [137, 80, 78, 71, 13, 10, 26, 10].every(
          (value, index) => bytes[index] === value
        )) ||
      (args.contentType === "image/jpeg" &&
        bytes[0] === 255 &&
        bytes[1] === 216 &&
        bytes[2] === 255) ||
      (args.contentType === "image/webp" &&
        new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" &&
        new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP")
    if (!valid || bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES)
      throw new ConvexError("INVALID_IMAGE")
    // Check role before persisting bytes, then bind ownership in the same identity.
    await ctx.runQuery(internal.files.requireUploader, {})
    const storageId = await ctx.storage.store(
      new Blob([args.bytes], { type: args.contentType })
    )
    try {
      await ctx.runMutation(internal.files.recordUpload, { storageId })
    } catch (error) {
      await ctx.storage.delete(storageId)
      throw error
    }
    return storageId
  },
})

export const requireUploader = internalQuery({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const user = await requireSignedInUser(ctx)
    if (user.kind === "rider") throw new ConvexError("FORBIDDEN")
    return null
  },
})

export async function requireOwnedImage(
  ctx: MutationCtx,
  storageId: Id<"_storage">
) {
  const user = await requireSignedInUser(ctx)
  const owner = await ctx.db
    .query("fileOwners")
    .withIndex("by_storageId", (q) => q.eq("storageId", storageId))
    .unique()
  const metadata = await ctx.db.system.get("_storage", storageId)
  if (
    user.kind === "rider" ||
    !owner ||
    owner.tokenIdentifier !== user.tokenIdentifier
  )
    throw new ConvexError("FORBIDDEN")
  if (
    !metadata ||
    metadata.size > MAX_IMAGE_BYTES ||
    !["image/jpeg", "image/png", "image/webp"].includes(
      metadata.contentType ?? ""
    )
  )
    throw new ConvexError("INVALID_IMAGE")
}

export const deleteIfUnreferenced = mutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwnedImage(ctx, args.storageId)
    await deleteStorageIfUnreferenced(ctx, args.storageId)
    return null
  },
})
