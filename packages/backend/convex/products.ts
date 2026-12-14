import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server"
import { z } from "zod"
import { ConvexError, v } from "convex/values"
import type { Doc } from "./_generated/dataModel"
import type { MutationCtx, QueryCtx } from "./_generated/server"
import { mutation, query } from "./_generated/server"
import { isBusinessSuspended, requireManagedBusiness } from "./access"
import { deleteStorageIfUnreferenced, requireOwnedImage } from "./files"
import { storeProduct } from "./schema"

const stockSchema = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER)
  .optional()

function assertPrice(price: number) {
  if (!Number.isFinite(price) || price < 0) {
    throw new ConvexError("INVALID_PRICE")
  }
}

export function productSupportsDelivery(doc: Doc<"products">): boolean {
  return doc.supportsDelivery !== false
}

export async function toStoreProduct(
  ctx: QueryCtx | MutationCtx,
  doc: Doc<"products">
) {
  return {
    id: doc._id,
    name: doc.name,
    description: doc.description,
    price: doc.price,
    available: doc.available,
    stock: doc.stock,
    supportsDelivery: productSupportsDelivery(doc),
    photoUrl: doc.photoStorageId
      ? await ctx.storage.getUrl(doc.photoStorageId)
      : null,
  }
}

export const listManaged = query({
  args: { slug: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(storeProduct),
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const result = await ctx.db
      .query("products")
      .withIndex("by_businessId", (q) => q.eq("businessId", business._id))
      .order("desc")
      .paginate(args.paginationOpts)

    return {
      ...result,
      page: await Promise.all(
        result.page.map((row) => toStoreProduct(ctx, row))
      ),
    }
  },
})

export const getManaged = query({
  args: { slug: v.string(), productId: v.id("products") },
  returns: v.union(storeProduct, v.null()),
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const product = await ctx.db.get("products", args.productId)
    if (!product || product.businessId !== business._id) {
      return null
    }
    return await toStoreProduct(ctx, product)
  },
})

export const getAvailableForStore = query({
  args: { slug: v.string(), productId: v.id("products") },
  returns: v.union(storeProduct, v.null()),
  handler: async (ctx, args) => {
    const business = await ctx.db
      .query("businesses")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique()
    if (!business || isBusinessSuspended(business)) {
      return null
    }

    const product = await ctx.db.get("products", args.productId)
    if (!product || product.businessId !== business._id || !product.available) {
      return null
    }
    return await toStoreProduct(ctx, product)
  },
})

export const create = mutation({
  args: {
    slug: v.string(),
    name: v.string(),
    description: v.string(),
    price: v.number(),
    available: v.boolean(),
    stock: v.optional(v.number()),
    supportsDelivery: v.boolean(),
    photoStorageId: v.optional(v.id("_storage")),
  },
  returns: storeProduct,
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    if (args.photoStorageId) await requireOwnedImage(ctx, args.photoStorageId)
    assertPrice(args.price)
    if (!stockSchema.safeParse(args.stock).success)
      throw new ConvexError("INVALID_STOCK")

    const id = await ctx.db.insert("products", {
      businessId: business._id,
      name: args.name,
      description: args.description,
      price: args.price,
      available: args.available,
      stock: args.stock,
      supportsDelivery: args.supportsDelivery,
      photoStorageId: args.photoStorageId,
    })
    const row = await ctx.db.get("products", id)
    if (!row) {
      throw new Error("Insert did not persist the product")
    }
    return await toStoreProduct(ctx, row)
  },
})

export const update = mutation({
  args: {
    slug: v.string(),
    productId: v.id("products"),
    name: v.string(),
    description: v.string(),
    price: v.number(),
    available: v.boolean(),
    stock: v.optional(v.number()),
    supportsDelivery: v.boolean(),
    photoStorageId: v.optional(v.id("_storage")),
    clearPhoto: v.boolean(),
    clearStock: v.optional(v.boolean()),
    originalStock: v.optional(v.string()),
  },
  returns: storeProduct,
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const product = await ctx.db.get("products", args.productId)
    if (!product || product.businessId !== business._id) {
      throw new ConvexError("NOT_FOUND")
    }
    if (args.photoStorageId) await requireOwnedImage(ctx, args.photoStorageId)
    assertPrice(args.price)
    if (!stockSchema.safeParse(args.stock).success)
      throw new ConvexError("INVALID_STOCK")

    const requestedStock = args.clearStock ? undefined : args.stock
    const stockChanged = args.originalStock !== String(requestedStock ?? "")
    if (
      stockChanged &&
      args.originalStock !== undefined &&
      args.originalStock !== String(product.stock ?? "")
    ) {
      throw new ConvexError("STOCK_CHANGED")
    }
    let nextPhoto = product.photoStorageId
    let previousPhotoToDelete: typeof product.photoStorageId
    if (args.clearPhoto) {
      previousPhotoToDelete = product.photoStorageId
      nextPhoto = undefined
    } else if (args.photoStorageId) {
      if (product.photoStorageId !== args.photoStorageId) {
        previousPhotoToDelete = product.photoStorageId
      }
      nextPhoto = args.photoStorageId
    }

    await ctx.db.replace("products", product._id, {
      businessId: product.businessId,
      name: args.name,
      description: args.description,
      price: args.price,
      available: args.available,
      stock:
        stockChanged && (args.clearStock || args.stock !== undefined)
          ? requestedStock
          : product.stock,
      supportsDelivery: args.supportsDelivery,
      ...(nextPhoto ? { photoStorageId: nextPhoto } : {}),
    })

    const row = await ctx.db.get("products", product._id)
    if (!row) {
      throw new Error("Update did not persist the product")
    }
    if (previousPhotoToDelete) {
      await deleteStorageIfUnreferenced(ctx, previousPhotoToDelete)
    }
    return await toStoreProduct(ctx, row)
  },
})

export const remove = mutation({
  args: {
    slug: v.string(),
    productId: v.id("products"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const business = await requireManagedBusiness(ctx, args.slug)
    const product = await ctx.db.get("products", args.productId)
    if (!product || product.businessId !== business._id) {
      throw new ConvexError("NOT_FOUND")
    }
    await ctx.db.delete("products", product._id)
    if (product.photoStorageId) {
      await deleteStorageIfUnreferenced(ctx, product.photoStorageId)
    }
    return null
  },
})

export const listForStore = query({
  args: { slug: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(storeProduct),
  handler: async (ctx, args) => {
    const business = await ctx.db
      .query("businesses")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique()
    if (!business || isBusinessSuspended(business))
      throw new ConvexError("NOT_FOUND")
    const result = await ctx.db
      .query("products")
      .withIndex("by_businessId_and_available", (q) =>
        q.eq("businessId", business._id).eq("available", true)
      )
      .order("desc")
      .paginate(args.paginationOpts)
    return {
      ...result,
      page: await Promise.all(
        result.page.map((row) => toStoreProduct(ctx, row))
      ),
    }
  },
})

// Resolve the whole cart in one snapshot. A failed read must never look like
// a missing product, since the storefront removes missing items from cookies.
export const listForCart = query({
  args: { slug: v.string(), productIds: v.array(v.string()) },
  returns: v.array(storeProduct),
  handler: async (ctx, args) => {
    if (args.productIds.length > 50) throw new ConvexError("INVALID_ITEMS")
    const business = await ctx.db
      .query("businesses")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique()
    if (!business || isBusinessSuspended(business))
      throw new ConvexError("NOT_FOUND")
    const products = await Promise.all(
      [...new Set(args.productIds)].map(async (value) => {
        const id = ctx.db.normalizeId("products", value)
        const product = id && (await ctx.db.get("products", id))
        if (
          !product ||
          product.businessId !== business._id ||
          !product.available
        )
          return null
        return toStoreProduct(ctx, product)
      })
    )
    return products.filter((product) => product !== null)
  },
})
