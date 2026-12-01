import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { $catchExpression } from "vibelang-runtime/internal";
import * as Effect_1 from "effect/Effect";
import * as runtime from "vibelang-runtime/internal";
// expect-result: {"tags":["Circle","Empty","Rectangle"],"empty":"Empty","circle":2,"rectangle":[3,null],"separators":["A","B","C"],"rejected":true,"isAnyOf":true,"matched":"round","schemaNamedData":"ok","json":"{\"_tag\":\"Circle\",\"radius\":2}"}
// VIP-74: `schema data` is the Schema.TaggedUnion that typescript/main.ts
// writes by hand, with the same declarations. `schema data { … }` without a
// name on the line still declares an ordinary schema named `data`.
export const Shape = Schema.TaggedUnion({
    Empty: {},
    Circle: {
        radius: Schema.Number,
    },
    Rectangle: {
        width: Schema.mutableKey(Schema.Number), height: Schema.mutableKey(Schema.optional(Schema.Number)),
    },
});
export const Separated = Schema.TaggedUnion({
    A: {}, B: {}, C: {},
});
const data = Schema.Struct({
    label: Schema.String,
});
export function main() {
    return Effect_1.gen(function* main() {
        const decode = Schema.decodeUnknownEffect(Shape);
        const empty = yield* decode({ _tag: "Empty" });
        const circle = yield* decode({ _tag: "Circle", radius: 2 });
        const rectangle = yield* decode({ _tag: "Rectangle", width: 3 });
        const rejected = yield* runtime.$catch(yield* (() => { return Effect_1.sync(() => { return decode({ _tag: "Triangle" }); }); })(), () => Effect_1.sync(() => { return "rejected"; }));
        const encoded = yield* Schema.encodeEffect(Shape)(circle);
        const named = yield* Schema.decodeUnknownEffect(data)({ label: "ok" });
        return {
            tags: Object.keys(Shape.cases).sort(),
            empty: empty._tag,
            circle: Shape.guards.Circle(circle) ? circle.radius : -1,
            rectangle: Shape.guards.Rectangle(rectangle) ? [rectangle.width, rectangle.height ?? null] : [],
            separators: Object.keys(Separated.cases).sort(),
            rejected: rejected === "rejected",
            isAnyOf: Shape.isAnyOf(["Circle", "Empty"])(circle),
            matched: Shape.match(circle, { Empty: () => "none", Circle: () => "round", Rectangle: () => "box" }),
            schemaNamedData: named.label,
            json: yield* runtime.$catch(yield* (() => { return Effect_1.sync(() => { return Effect.try(() => JSON.stringify(encoded)); }); })(), () => Effect_1.sync(() => { return ""; })),
        };
    });
}
