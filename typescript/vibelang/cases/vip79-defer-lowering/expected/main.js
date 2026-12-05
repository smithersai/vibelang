import * as Effect from "effect/Effect";
import { $catchExpression, $schemaErrorMatcher, TaggedError } from "vibelang-runtime/internal";
import * as Effect_1 from "effect/Effect";
import * as runtime from "vibelang-runtime/internal";
// expect-result: {"sync":["body","sync"],"expression":["body","ran"],"block":["body","b2","b1"],"exit":["body","Success"],"failed":["body","Failure"],"order":["3","2","1"]}
// VIP-79 §2: each defer form is the Effect.addFinalizer call that
// typescript/main.ts writes by hand, and adds Scope to the requirements.
function note(log, label) {
    return Effect_1.gen(function* note() {
        log.push(label);
    });
}
export class Boom extends TaggedError("Boom") {
    static {
        $schemaErrorMatcher(this, "Boom", true);
    }
}
export function syncForm(log) {
    return Effect_1.gen(function* syncForm() {
        yield* Effect_1.addFinalizer(() => Effect_1.sync(() => { log.push("sync"); }));
        log.push("body");
    });
}
export function expressionForm(log) {
    return Effect_1.gen(function* expressionForm() {
        yield* Effect_1.addFinalizer(() => Effect_1.gen(function* () {
            yield* note(log, "ran");
        }));
        log.push("body");
    });
}
export function blockForm(log) {
    return Effect_1.gen(function* blockForm() {
        yield* Effect_1.addFinalizer(() => Effect_1.gen(function* () {
            yield* note(log, "b2");
            log.push("b1");
        }));
        log.push("body");
    });
}
export function exitForm(log, fail) {
    return Effect_1.gen(function* exitForm() {
        yield* Effect_1.addFinalizer(exit => Effect_1.gen(function* () {
            log.push(exit._tag);
        }));
        log.push("body");
        if (fail)
            return yield* Effect_1.fail(new Boom());
        return 1;
    });
}
export function main() {
    return Effect_1.gen(function* main() {
        const sync = [];
        yield* Effect.scoped(syncForm(sync));
        const expression = [];
        yield* Effect.scoped(expressionForm(expression));
        const block = [];
        yield* Effect.scoped(blockForm(block));
        const exit = [];
        yield* Effect.scoped(exitForm(exit, false));
        const failed = [];
        yield* runtime.$catch(yield* (() => { return Effect_1.sync(() => { return Effect.scoped(exitForm(failed, true)); }); })(), () => Effect_1.sync(() => { return 0; }));
        const order = [];
        yield* Effect.scoped(Effect_1.gen(function* () {
            yield* Effect_1.addFinalizer(() => Effect_1.sync(() => { order.push("1"); }));
            yield* Effect_1.addFinalizer(() => Effect_1.sync(() => { order.push("2"); }));
            yield* Effect_1.addFinalizer(() => Effect_1.sync(() => { order.push("3"); }));
        }));
        return { sync, expression, block, exit, failed, order };
    });
}
