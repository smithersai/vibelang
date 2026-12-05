/**
 * Whether a failure is the permission kernel's refusal (VIP-71 rule 3: a call
 * the kernel refused is not recorded, because the provider never saw it).
 *
 * The refusal can sit anywhere in the failure's chain: a guard's
 * PlatformError keeps it as `reason` or `cause`, and a model call's refusal is
 * an `AiError` whose `AuthenticationError` reason keeps the refusal's tag in
 * its metadata under {@link kernelRefusalKey}, because that reason has no
 * cause field of its own.
 *
 * @internal
 */

/** The metadata key a wrapped kernel refusal keeps its tag under; no provider writes it. */
export const kernelRefusalKey = "vibelang/permissionRefusal"

const isRefusalTag = (tag: unknown): boolean => tag === "PermissionDenied" || tag === "PermissionRequired"

/** True when `error`, or a failure it wraps, is a permission kernel refusal. */
export const refusedByKernel = (error: unknown, depth = 0): boolean => {
  if (depth > 16 || typeof error !== "object" || error === null) return false
  const link = error as {
    readonly _tag?: unknown
    readonly reason?: unknown
    readonly cause?: unknown
    readonly metadata?: { readonly [key: string]: unknown } | null
  }
  if (isRefusalTag(link._tag)) return true
  if (typeof link.metadata === "object" && link.metadata !== null && isRefusalTag(link.metadata[kernelRefusalKey])) {
    return true
  }
  return refusedByKernel(link.reason, depth + 1) || (link.cause !== link.reason && refusedByKernel(link.cause, depth + 1))
}
