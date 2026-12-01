import { Effect, Schema } from "effect";
export declare const NoteId: Schema.brand<Schema.String, "NoteId">;
export type NoteId = typeof NoteId.Type;
export declare const TaggedId: Schema.brand<Schema.String, "app/TaggedId">;
export type TaggedId = typeof TaggedId.Type;
export declare const Port: Schema.Int;
export type Port = typeof Port.Type;
export declare const Ratio: Schema.Number;
export type Ratio = typeof Ratio.Type;
export declare const Offset: Schema.Int;
export type Offset = typeof Offset.Type;
export declare const Email: Schema.brand<Schema.String, "Email">;
export type Email = typeof Email.Type;
export declare const Slug: Schema.String;
export type Slug = typeof Slug.Type;
export declare const User: Schema.Struct<{
    readonly id: Schema.brand<Schema.String, "User.id">;
    readonly age: Schema.Int;
    readonly bio: Schema.optional<Schema.String>;
}>;
export type User = typeof User.Type;
export declare const Event: Schema.TaggedUnion<{
    readonly Created: Schema.TaggedStruct<"Created", {
        readonly id: Schema.brand<Schema.String, "Created.id">;
    }>;
    readonly Resized: Schema.TaggedStruct<"Resized", {
        readonly width: Schema.Int;
    }>;
}>;
export type Event = typeof Event.Type;
declare const Rejected_base: Schema.Class<Rejected, Schema.TaggedStruct<"Rejected", {
    readonly code: Schema.Int;
}>, import("effect/Cause").YieldableError>;
export declare class Rejected extends Rejected_base {
}
export declare function main(): Effect.Effect<{
    offset: number;
    tagged: string;
    event: "Created" | "Resized";
    failure: "Rejected";
    encodedId: string;
    roundTrip: boolean;
    wherePassesBeforeBrand: boolean;
}, Schema.SchemaError, never>;
export {};
