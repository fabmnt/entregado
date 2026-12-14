import type { Id } from "@entregado/backend"
import type { StoreProduct } from "@entregado/types"
import { z } from "zod"
import { api, getConvexClient } from "./convex"
import { isConvexErrorCode } from "./convex-error"
import { fieldErrorsFromZod } from "./businesses"
import { withCursorFallback } from "./pagination"

export const productFormSchema = z.object({
  name: z.string().trim().min(1, "El nombre es obligatorio").max(120),
  description: z
    .string()
    .trim()
    .min(1, "La descripción es obligatoria")
    .max(500),
  price: z
    .string()
    .trim()
    .min(1, "El precio es obligatorio")
    .refine((value) => {
      const parsed = Number(value.replace(",", "."))
      return Number.isFinite(parsed) && parsed >= 0
    }, "El precio debe ser 0 o más"),
  stock: z
    .string()
    .optional()
    .default("")
    .refine(
      (value) =>
        value === "" ||
        (Number.isSafeInteger(Number(value)) && Number(value) >= 0),
      "Existencias inválidas"
    ),
  available: z.boolean(),
  supportsDelivery: z.boolean(),
})

export type ProductFieldErrors = Partial<
  Record<"name" | "description" | "price" | "photo" | "stock", string>
>

export type ProductMutationResult =
  | { ok: true; product: StoreProduct }
  | { ok: false; status: 400; error: string; fieldErrors: ProductFieldErrors }
  | { ok: false; status: 401; error: string; fieldErrors: ProductFieldErrors }
  | { ok: false; status: 403; error: string; fieldErrors: ProductFieldErrors }

export type ProductDeleteResult = { ok: true } | { ok: false; error: string }

function parsePrice(raw: string): number {
  return Number(raw.replace(",", "."))
}

function mapProductError(error: unknown): ProductMutationResult | null {
  if (isConvexErrorCode(error, "UNAUTHENTICATED")) {
    return {
      ok: false,
      status: 401,
      error: "Inicia sesión para guardar",
      fieldErrors: {},
    }
  }
  if (
    isConvexErrorCode(error, "FORBIDDEN") ||
    isConvexErrorCode(error, "NOT_FOUND")
  ) {
    return {
      ok: false,
      status: 403,
      error: "No puedes editar este producto",
      fieldErrors: {},
    }
  }
  if (isConvexErrorCode(error, "STOCK_CHANGED")) {
    return {
      ok: false,
      status: 400,
      error:
        "Las existencias cambiaron. Recarga el producto antes de ajustar la cantidad.",
      fieldErrors: {},
    }
  }
  if (isConvexErrorCode(error, "INVALID_PRICE")) {
    return {
      ok: false,
      status: 400,
      error: "Revisa el precio",
      fieldErrors: { price: "El precio debe ser 0 o más" },
    }
  }
  return null
}

const PRODUCT_PAGE_SIZE = 20

export async function listManagedProducts(
  slug: string,
  token: string,
  cursor: string | null
) {
  return await withCursorFallback(cursor, (pageCursor) =>
    getConvexClient(token).query(api.products.listManaged, {
      slug,
      paginationOpts: { numItems: PRODUCT_PAGE_SIZE, cursor: pageCursor },
    })
  )
}

export async function getManagedProduct(
  slug: string,
  productId: Id<"products">,
  token: string
): Promise<StoreProduct | null> {
  return await getConvexClient(token).query(api.products.getManaged, {
    slug,
    productId,
  })
}

export async function createProduct(
  slug: string,
  input: unknown,
  token: string | null,
  photoStorageId?: Id<"_storage">
): Promise<ProductMutationResult> {
  const parsed = productFormSchema.safeParse(input)

  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: "Revisa los datos del producto",
      fieldErrors: fieldErrorsFromZod(parsed.error),
    }
  }

  if (!token) {
    return {
      ok: false,
      status: 401,
      error: "Inicia sesión para guardar",
      fieldErrors: {},
    }
  }

  try {
    const product = await getConvexClient(token).mutation(api.products.create, {
      slug,
      name: parsed.data.name,
      description: parsed.data.description,
      price: parsePrice(parsed.data.price),
      available: parsed.data.available,
      stock: parsed.data.stock === "" ? undefined : Number(parsed.data.stock),
      supportsDelivery: parsed.data.supportsDelivery,
      ...(photoStorageId ? { photoStorageId } : {}),
    })
    return { ok: true, product }
  } catch (error) {
    const mapped = mapProductError(error)
    if (mapped) {
      return mapped
    }
    throw error
  }
}

export async function updateProduct(
  slug: string,
  productId: Id<"products">,
  input: unknown,
  token: string | null,
  options: {
    photoStorageId?: Id<"_storage">
    clearPhoto: boolean
    originalStock: string
  }
): Promise<ProductMutationResult> {
  const parsed = productFormSchema.safeParse(input)

  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: "Revisa los datos del producto",
      fieldErrors: fieldErrorsFromZod(parsed.error),
    }
  }

  if (!token) {
    return {
      ok: false,
      status: 401,
      error: "Inicia sesión para guardar",
      fieldErrors: {},
    }
  }

  try {
    const product = await getConvexClient(token).mutation(api.products.update, {
      slug,
      productId,
      clearStock: parsed.data.stock === "",
      originalStock: options.originalStock,
      name: parsed.data.name,
      description: parsed.data.description,
      price: parsePrice(parsed.data.price),
      available: parsed.data.available,
      stock: parsed.data.stock === "" ? undefined : Number(parsed.data.stock),
      supportsDelivery: parsed.data.supportsDelivery,
      clearPhoto: options.clearPhoto,
      ...(options.photoStorageId
        ? { photoStorageId: options.photoStorageId }
        : {}),
    })
    return { ok: true, product }
  } catch (error) {
    const mapped = mapProductError(error)
    if (mapped) {
      return mapped
    }
    throw error
  }
}

export async function deleteProduct(
  slug: string,
  productId: Id<"products">,
  token: string
): Promise<ProductDeleteResult> {
  try {
    await getConvexClient(token).mutation(api.products.remove, {
      slug,
      productId,
    })
    return { ok: true }
  } catch (error) {
    if (isConvexErrorCode(error, "UNAUTHENTICATED")) {
      return { ok: false, error: "Inicia sesión para eliminar" }
    }
    if (
      isConvexErrorCode(error, "FORBIDDEN") ||
      isConvexErrorCode(error, "NOT_FOUND")
    ) {
      return { ok: false, error: "No puedes eliminar este producto" }
    }
    return { ok: false, error: "No se pudo eliminar este producto" }
  }
}
