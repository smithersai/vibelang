import * as Schema from "effect/Schema";
import { $catchExpression } from "vibelang-runtime/internal";
import * as Effect from "effect/Effect";
import * as runtime from "vibelang-runtime/internal";
// expect-result: {"absent":["Sent",false],"present":["Sent","fast"],"undefinedRejected":true,"data":"plain","roundTrip":["_tag","tracking"]}
// rule-evidence: docs/design/vips/0074-schema-data.md#syntax
// VIP-74: under exactOptionalPropertyTypes a variant's `?` field is
// Schema.optionalKey, so an explicit undefined does not decode; and
// `schema data = T` still declares an ordinary schema named `data`.
export const Delivery = Schema.TaggedUnion({
    Waiting: {},
    Sent: {
        tracking: Schema.String, note: Schema.optionalKey(Schema.String),
    },
});
const data = Schema.String;
export function main() {
    return Effect.gen(function* main() {
        const decode = Schema.decodeUnknownEffect(Delivery);
        const absent = yield* decode({ _tag: "Sent", tracking: "T-1" });
        const present = yield* decode({ _tag: "Sent", tracking: "T-2", note: "fast" });
        const undefinedNote = yield* runtime.$catch(yield* (() => { return Effect.sync(() => { return decode({ _tag: "Sent", tracking: "T-3", note: undefined }); }); })(), () => Effect.sync(() => { return "rejected"; }));
        const plain = yield* Schema.decodeUnknownEffect(data)("plain");
        const encoded = yield* Schema.encodeEffect(Delivery)(absent);
        return {
            absent: [absent._tag, absent._tag === "Sent" && "note" in absent],
            present: [present._tag, present._tag === "Sent" ? present.note ?? null : null],
            undefinedRejected: undefinedNote === "rejected",
            data: plain,
            roundTrip: Object.keys(encoded).sort(),
        };
    });
}
