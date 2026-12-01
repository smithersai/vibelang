import * as Schema from "effect/Schema";
import { $catchExpression, $schemaErrorMatcher } from "vibelang-runtime/internal";
import * as Effect from "effect/Effect";
import * as runtime from "vibelang-runtime/internal";
// expect-result: {"offset":-3,"tagged":"t_1","event":"Created","failure":"Rejected","encodedId":"u_1","roundTrip":true,"wherePassesBeforeBrand":true}
// VIP-77 §2 and §5: every form lowers to Schema.check and Schema.brand, with
// `where` before `brand`, and the declarations are plain Effect types.
export const NoteId = Schema.String.pipe(Schema.brand("NoteId"));
export const TaggedId = Schema.String.pipe(Schema.brand("app/TaggedId"));
export const Port = Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 65535 })));
export const Ratio = Schema.Number.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1, exclusiveMaximum: true })));
export const Offset = Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: -10, maximum: 10 })));
export const Email = Schema.String.pipe(Schema.check(Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/)), Schema.brand("Email"));
export const Slug = Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z0-9-]+$/)), Schema.check(Schema.makeFilter((s) => s.length <= 64)));
export const User = Schema.Struct({
    id: Schema.String.pipe(Schema.brand("User.id")),
    age: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 150 }))),
    bio: Schema.optional(Schema.String.pipe(Schema.check(Schema.makeFilter((s) => s.length <= 500)))),
});
export const Event = Schema.TaggedUnion({
    Created: {
        id: Schema.String.pipe(Schema.brand("Created.id")),
    },
    Resized: {
        width: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 4096 }))),
    },
});
export class Rejected extends Schema.TaggedError()("Rejected", {
    code: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 400, maximum: 599 }))),
}) {
    static {
        $schemaErrorMatcher(this, "Rejected");
    }
}
export function main() {
    return Effect.gen(function* main() {
        const offset = yield* Schema.decodeUnknownEffect(Offset)(-3);
        const tagged = yield* Schema.decodeUnknownEffect(TaggedId)("t_1");
        const event = yield* Schema.decodeUnknownEffect(Event)({ _tag: "Created", id: "e_1" });
        const failure = yield* Schema.decodeUnknownEffect(Rejected)({ _tag: "Rejected", code: 404 });
        const user = yield* Schema.decodeUnknownEffect(User)({ id: "u_1", age: 30 });
        const encoded = yield* Schema.encodeEffect(User)(user);
        const again = yield* Schema.decodeUnknownEffect(User)(encoded);
        // A branded value cannot exist without passing its refinement.
        const rejected = yield* runtime.$catch(yield* (() => { return Effect.sync(() => { return Schema.decodeUnknownEffect(Email)("not-an-email"); }); })(), () => Effect.sync(() => { return "rejected"; }));
        return {
            offset: Number(offset),
            tagged: String(tagged),
            event: event._tag,
            failure: failure._tag,
            encodedId: encoded.id,
            roundTrip: again.id === user.id && again.age === user.age,
            wherePassesBeforeBrand: rejected === "rejected",
        };
    });
}
