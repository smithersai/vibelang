import { Effect, Schema } from "effect"

export const Shape = Schema.TaggedUnion({
  Empty: {},
  Circle: { radius: Schema.Number },
  Rectangle: {
    width: Schema.mutableKey(Schema.Number),
    height: Schema.mutableKey(Schema.optional(Schema.Number)),
  },
})
export type Shape = typeof Shape.Type

export const Separated = Schema.TaggedUnion({ A: {}, B: {}, C: {} })
export type Separated = typeof Separated.Type

export declare function main(): Effect.Effect<{
  tags: Array<string>
  empty: Shape["_tag"]
  circle: number
  rectangle: Array<number | null>
  separators: Array<string>
  rejected: boolean
  isAnyOf: boolean
  matched: string
  schemaNamedData: string
  json: string
}, Schema.SchemaError>
