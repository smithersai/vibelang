export interface FileSource { path: string; source: string }
export interface Project {
  name: string
  mode?: "preview" | "full" | "local"
  revision?: string
  files: FileSource[]
  manifests: FileSource[]
  skipped: string[]
}

export const sample: Project = {
  name: 'Order fulfillment',
  files: [{
    path: 'src/orders.ts',
    source: `import { Effect } from "effect"

export interface Customer {
  email: string
}

export type Status = "paid" | "shipped"

export interface Order {
  customer: Customer
  status: Status
}

export function dispatch(order: Order) {
  return Effect.gen(function* () {
    yield* Effect.log(order.customer.email)
    return { ...order, status: "shipped" }
  })
}
`,
  }],
  manifests: [{ path: 'package.json', source: '{"dependencies":{"effect":"4.1.1"}}' }],
  skipped: [],
}
