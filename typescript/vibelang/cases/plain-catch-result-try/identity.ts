import { Schema } from "effect"

// Throws for a value with no JSON form, as a schema projection can.
export const identity = (value: unknown): unknown => {
  if (value === "bad") throw new Error("no JSON representation")
  return value
}

// JSON.parse, from TypeScript: its exception is JavaScript's.
export const parseJson = (text: string): unknown => JSON.parse(text)

// JSON.stringify, from TypeScript.
export const stringifyJson = (value: unknown): string => JSON.stringify(value)

// Schema.decodeUnknownSync, from TypeScript: throws SchemaError.
export const decodeString = (value: unknown): string => Schema.decodeUnknownSync(Schema.String)(value)
