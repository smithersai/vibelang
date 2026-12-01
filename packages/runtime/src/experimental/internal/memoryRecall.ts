/**
 * The rankings beside keyword recall (VIP-66): full-text search in the
 * database, and semantic search over embeddings in this process.
 *
 * @internal
 */
import * as Effect from "effect/Effect"
import type * as EmbeddingModel from "effect/ai/EmbeddingModel"
import type { Recall, Recalled } from "../Memory.js"
import type { Fail } from "./memoryStore.js"

type Compare = (left: Recalled, right: Recalled) => number

/**
 * Full-text ranking: the store's database matches whole words and scores
 * each row. A store with no full-text search fails with `fts_not_enabled`.
 */
export const fts = (fail: Fail, terms: (query: string) => ReadonlyArray<string>, compare: Compare): Recall =>
({ banks, query }, store) =>
  Effect.gen(function*() {
    const words = terms(query)
    if (banks.length === 0 || words.length === 0) return []
    const search = store.searchText
    if (search === undefined) {
      return yield* Effect.fail(fail("fts_not_enabled", "full-text recall is not available: this store has no full-text search"))
    }
    const found = yield* Effect.forEach(banks, ({ namespace }) => search(namespace, words), { concurrency: 4 })
    return found
      .flatMap((rows, index) =>
        rows.map((row): Recalled => ({
          bank: banks[index]!.bank,
          key: row.key,
          text: row.text,
          score: row.score,
          updatedAtMs: row.updatedAtMs
        }))
      )
      .sort(compare)
  })

/** Texts whose vectors one ranking remembers, so a row is embedded once. */
const maxCached = 4_096

/** Texts sent to the embedding model in one request. */
const batch = 64

const cosine = (left: ReadonlyArray<number>, right: ReadonlyArray<number>): number | undefined => {
  if (left.length !== right.length || left.length === 0) return undefined
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index++) {
    dot += left[index]! * right[index]!
    leftNorm += left[index]! * left[index]!
    rightNorm += right[index]! * right[index]!
  }
  return leftNorm === 0 || rightNorm === 0 ? 0 : dot / Math.sqrt(leftNorm * rightNorm)
}

/**
 * Semantic ranking over `model`: the query and each row's key and text are
 * embedded, and rows are ranked by cosine similarity, searched in this
 * process. Rows at or under `minScore` are left out. A model that cannot be
 * reached fails with `embedding_unavailable`; vectors of different lengths
 * fail with `vector_model_mismatch`.
 */
export const semantic = (
  model: EmbeddingModel.EmbeddingModel,
  fail: Fail,
  compare: Compare,
  minScore: number
): Recall => {
  const vectors = new Map<string, ReadonlyArray<number>>()
  const embed = (texts: ReadonlyArray<string>) =>
    Effect.gen(function*() {
      // This call's own vectors. A cache hit is copied here before the first
      // request, so another recall evicting it meanwhile takes nothing away.
      const mine = new Map<string, ReadonlyArray<number>>()
      const missing: Array<string> = []
      for (const text of new Set(texts)) {
        const cached = vectors.get(text)
        if (cached === undefined) missing.push(text)
        else mine.set(text, cached)
      }
      for (let start = 0; start < missing.length; start += batch) {
        const slice = missing.slice(start, start + batch)
        const response = yield* Effect.mapError(model.embedMany(slice), (cause) =>
          fail("embedding_unavailable", "the embedding model could not embed memory rows", { cause }))
        if (response.embeddings.length !== slice.length) {
          return yield* Effect.fail(fail("embedding_unavailable", "the embedding model answered with the wrong number of vectors"))
        }
        slice.forEach((text, index) => {
          mine.set(text, response.embeddings[index]!.vector)
          vectors.set(text, response.embeddings[index]!.vector)
        })
        // The bound holds after every batch, so a recall whose later batch
        // fails leaves the cache no larger than one that finished. Oldest
        // first out; this call scores from `mine`.
        for (const key of vectors.keys()) {
          if (vectors.size <= maxCached) break
          vectors.delete(key)
        }
      }
      return texts.map((text) => mine.get(text)!)
    })
  return ({ banks, query }, store) =>
    Effect.gen(function*() {
      if (banks.length === 0 || query.trim() === "") return []
      const rows = yield* Effect.forEach(banks, ({ namespace }) => store.searchRows(namespace), { concurrency: 4 })
      const candidates = rows.flatMap((bankRows, index) => bankRows.map((row) => ({ bank: banks[index]!.bank, row })))
      if (candidates.length === 0) return []
      const [target, ...embedded] = yield* embed([query, ...candidates.map(({ row }) => `${row.key}\n${row.text}`)])
      const ranked: Array<Recalled> = []
      for (const [index, { bank, row }] of candidates.entries()) {
        const score = cosine(target!, embedded[index]!)
        if (score === undefined) {
          return yield* Effect.fail(fail("vector_model_mismatch", "the embedding model gave vectors of different lengths"))
        }
        if (score > minScore) ranked.push({ bank, key: row.key, text: row.text, score, updatedAtMs: row.updatedAtMs })
      }
      return ranked.sort(compare)
    })
}
