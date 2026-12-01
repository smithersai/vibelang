// The order desk of design 5.4: three record forms, an invariant and a guarded, irreversible action.
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({
  kit: 1,
  name: "shopops",
  extension: ".ops",
  codes: "SO",
  runtime: { module: "shopops", dev: "./src/index.vibe" },
  enums: { OrderStatus: ["pending", "paid", "shipped", "refunded"] },
  forms: {
    customer: { type: "Customer", fields: { email: { type: "string", required: true } } },
    order: {
      type: "Order",
      fields: {
        customer: { key: "for", type: "Customer", required: true },
        status: { type: "OrderStatus", default: "pending" },
        total: { type: "number", required: true },
      },
    },
    refund: {
      type: "Refund",
      fields: {
        order: { key: "of", type: "Order", required: true },
        amount: { type: "number", required: true },
        reason: { type: "string", required: true },
      },
    },
  },
  ontology: {
    objects: { Customer: { key: "email" } },
    rules: {
      PositiveTotal: { on: "Order", code: "SO2001", at: "total", require: { path: "total", gt: 0 }, message: "An order total is positive." },
    },
    actions: {
      refund: {
        on: "Refund",
        tier: "irreversible",
        capabilities: ["net:post:https://api.stripe.com/**"],
        effects: { reads: [], writes: ["net:post:https://api.stripe.com/**"] },
        allowedWhen: [
          { code: "SO2101", at: "order", require: { path: "order.status", in: ["paid", "shipped"] }, message: "Only a paid or shipped order can be refunded." },
          { code: "SO2102", at: "amount", require: { path: "amount", lte: { path: "order.total" } }, message: "A refund cannot exceed the order total." },
        ],
      },
    },
  },
})
