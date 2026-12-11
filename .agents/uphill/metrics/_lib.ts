import { appendFileSync } from "node:fs"
export const ROOT = process.cwd()

export function metricsPath(): string {
  const path = process.env.UPHILL_METRICS
  if (!path) throw new Error("UPHILL_METRICS environment variable is not set")
  return path
}

export function quote(value: string): string {
  const escaped = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ")
  return `"${escaped}"`
}

export function emit(
  metric: string,
  value: string | number,
  opts?: { item?: string; target?: string | number; note?: string }
): void {
  const parts = [metric]
  if (opts?.item !== undefined) parts.push(quote(opts.item))
  parts.push(String(value))
  if (opts?.target !== undefined) parts.push("target", String(opts.target))
  if (opts?.note !== undefined) parts.push("note", quote(opts.note))
  appendFileSync(metricsPath(), `${parts.join(" ")}\n`)
}

