import { Effect, Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"

export const NoteId = Schema.String.pipe(Schema.brand("NoteId"))
export type NoteId = typeof NoteId.Type

export const Note = Schema.Struct({
  id: NoteId,
  title: Schema.String,
})
export type Note = typeof Note.Type

export class NoteNotFound extends Schema.TaggedError<NoteNotFound>()("NoteNotFound", {
  id: NoteId,
}) {}

export class NoteSaveError extends Schema.TaggedError<NoteSaveError>()("NoteSaveError", {
  reason: Schema.String,
}) {}

export const NotesApi = HttpApi.make("NotesApi")
  .add(
    HttpApiGroup.make("NotesApi").add(
      HttpApiEndpoint.get("list", "/notes", {
        query: Schema.Struct({ q: Schema.optional(Schema.String), limit: Schema.optional(Schema.Int) }),
        success: Schema.Array(Note),
      }),
      HttpApiEndpoint.get("get", "/notes/:id", {
        params: Schema.Struct({ id: NoteId }),
        success: Note,
        error: HttpApiSchema.status(404)(NoteNotFound),
      }),
      HttpApiEndpoint.put("save", "/notes/:id", {
        params: Schema.Struct({ id: NoteId }),
        payload: Note,
        success: Note,
        error: HttpApiSchema.status(422)(NoteSaveError),
      }),
      HttpApiEndpoint.delete("remove", "/notes/:id", {
        params: Schema.Struct({ id: NoteId }),
        success: HttpApiSchema.NoContent,
        error: HttpApiSchema.status(404)(NoteNotFound),
      }),
      HttpApiEndpoint.post("postNotes", "/notes", {
        headers: Schema.Struct({ "x-token": Schema.String }),
        payload: Note,
        success: HttpApiSchema.status(201)(Note),
        error: [HttpApiSchema.status(422)(NoteSaveError), NoteNotFound],
      }),
      HttpApiEndpoint.patch("patchNotes", "/notes/:id", {
        params: Schema.Struct({ id: Schema.String }),
        payload: Schema.Struct({
          title: Schema.String.pipe(Schema.check(Schema.makeFilter((s: string) => s.length > 0))),
        }),
        success: Note,
      }),
      HttpApiEndpoint.head("headNotes", "/notes/:id", {
        params: Schema.Struct({ id: Schema.String }),
        success: HttpApiSchema.NoContent,
      }),
      HttpApiEndpoint.options("optionsNotes", "/notes", {
        success: HttpApiSchema.NoContent,
      }),
    ),
    HttpApiGroup.make("admin").add(
      HttpApiEndpoint.get("getStats", "/stats", {
        success: Schema.Struct({
          notes: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: 1000000 }))),
        }),
      }),
    ),
  )
  .prefix("/api")

export declare function main(): Effect.Effect<{
  isApi: boolean
  identifier: "NotesApi"
  groups: Array<string>
  endpoints: Array<string>
  statuses: { get: Array<string>; save: Array<string>; remove: Array<string>; create: Array<string> }
  tokenHeader: boolean
}>
