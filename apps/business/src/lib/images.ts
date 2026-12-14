import type { Id } from "@entregado/backend"
import { api, getConvexClient } from "./convex"

const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"])

export function isFilledFile(value: FormDataEntryValue | null): value is File {
  return value instanceof File && value.size > 0
}

export function imageFieldError(file: File): string | null {
  if (!IMAGE_TYPES.has(file.type)) {
    return "Usa JPG, PNG o WebP"
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return "La imagen no puede pasar de 2 MB"
  }
  return null
}

export async function uploadImage(
  file: File,
  token: string
): Promise<Id<"_storage">> {
  return await getConvexClient(token).action(api.files.upload, {
    bytes: await file.arrayBuffer(),
    contentType: file.type,
  })
}

export async function deleteUploadedImage(
  storageId: Id<"_storage">,
  token: string
): Promise<boolean> {
  try {
    await getConvexClient(token).mutation(api.files.deleteIfUnreferenced, {
      storageId,
    })
    return true
  } catch {
    return false
  }
}
