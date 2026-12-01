import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Schema from "effect/Schema";
import { $schemaErrorMatcher } from "vibelang-runtime/internal";
import * as Effect from "effect/Effect";
import * as HttpApi_1 from "effect/http-api/HttpApi";
// expect-result: {"isApi":true,"identifier":"NotesApi","groups":["NotesApi","admin"],"endpoints":["DELETE /api/notes/:id","GET /api/notes","GET /api/notes/:id","GET /api/stats","HEAD /api/notes/:id","OPTIONS /api/notes","PATCH /api/notes/:id","POST /api/notes","PUT /api/notes/:id"],"statuses":{"get":["200","404"],"save":["200","422"],"remove":["204","404"],"create":["201","422","500"]},"tokenHeader":true}
// VIP-78 §3 and §5: an api declaration is the Effect HttpApi value that
// typescript/main.ts builds by hand, with the same declarations.
import { HttpApi, OpenApi } from "effect/http-api";
export const NoteId = Schema.String.pipe(Schema.brand("NoteId"));
export const Note = Schema.Struct({
    id: NoteId,
    title: Schema.String,
});
export class NoteNotFound extends Schema.TaggedError()("NoteNotFound", {
    id: NoteId,
}) {
    static {
        $schemaErrorMatcher(this, "NoteNotFound");
    }
}
export class NoteSaveError extends Schema.TaggedError()("NoteSaveError", {
    reason: Schema.String,
}) {
    static {
        $schemaErrorMatcher(this, "NoteSaveError");
    }
}
export const NotesApi = HttpApi_1.make("NotesApi").add(HttpApiGroup.make("NotesApi").add(HttpApiEndpoint.get("list", "/notes", {
    query: Schema.Struct({
        q: Schema.optional(Schema.String), limit: Schema.optional(Schema.Int),
    }), success: Schema.Array(Note)
}), HttpApiEndpoint.get("get", "/notes/:id", {
    params: Schema.Struct({
        id: NoteId,
    }), success: Note, error: HttpApiSchema.status(404)(NoteNotFound)
}), HttpApiEndpoint.put("save", "/notes/:id", {
    params: Schema.Struct({
        id: NoteId,
    }), payload: Note, success: Note, error: HttpApiSchema.status(422)(NoteSaveError)
}), HttpApiEndpoint.delete("remove", "/notes/:id", {
    params: Schema.Struct({
        id: NoteId,
    }), success: HttpApiSchema.NoContent, error: HttpApiSchema.status(404)(NoteNotFound)
}), HttpApiEndpoint.post("postNotes", "/notes", {
    headers: Schema.Struct({
        "x-token": Schema.String,
    }), payload: Note, success: HttpApiSchema.status(201)(Note), error: [HttpApiSchema.status(422)(NoteSaveError), NoteNotFound]
}), HttpApiEndpoint.patch("patchNotes", "/notes/:id", {
    params: Schema.Struct({ id: Schema.String }), payload: Schema.Struct({
        title: Schema.String.pipe(Schema.check(Schema.makeFilter((s) => s.length > 0))),
    }), success: Note
}), HttpApiEndpoint.head("headNotes", "/notes/:id", {
    params: Schema.Struct({ id: Schema.String }), success: HttpApiSchema
        .NoContent
}), HttpApiEndpoint.options("optionsNotes", "/notes", {
    success: HttpApiSchema
        .NoContent
})), HttpApiGroup.make("admin").add(HttpApiEndpoint.get("getStats", "/stats", {
    success: Schema.Struct({
        notes: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1000000 }))),
    })
}))).prefix("/api");
export function main() {
    return Effect.gen(function* main() {
        const spec = OpenApi.fromApi(NotesApi);
        const endpoints = [];
        HttpApi.reflect(NotesApi, {
            onGroup: () => { },
            onEndpoint: ({ endpoint }) => {
                endpoints.push(`${endpoint.method} ${endpoint.path}`);
            },
        });
        const responses = (path, method) => Object.keys(spec.paths[path]?.[method]?.responses ?? {}).sort();
        const create = spec.paths["/api/notes"]?.post;
        return {
            isApi: HttpApi.isHttpApi(NotesApi),
            identifier: NotesApi.identifier,
            groups: Object.keys(NotesApi.groups).sort(),
            endpoints: endpoints.sort(),
            statuses: {
                get: responses("/api/notes/{id}", "get"),
                save: responses("/api/notes/{id}", "put"),
                remove: responses("/api/notes/{id}", "delete"),
                create: responses("/api/notes", "post"),
            },
            tokenHeader: (create?.parameters ?? []).some((parameter) => parameter.name === "x-token" && parameter.in === "header"),
        };
    });
}
