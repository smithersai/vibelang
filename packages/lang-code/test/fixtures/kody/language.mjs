// kodylang's `object` form (roninjin10/kodylang, kody/ontology.kody) ported through `emit: { call }` with a
// `collect: "object"` link field (design 5.6, gate item 4). Only the object form: kodylang's lifecycles, statuses,
// registries and facts are not part of this port.
export default {
  kit: 1,
  name: "kody-slice",
  extension: ".kody",
  runtime: { module: "kodylang" },
  forms: {
    object: {
      type: "ObjectType",
      doc: "An object type: a noun with a store (a D1 table) and links, each a foreign key.",
      header: { inline: "store" },
      body: "optional",
      emit: { call: "objectType", meta: "{ name: $name.str, store: $store, links: $links }" },
      fields: {
        store: { key: false, type: "string", required: true },
        links: {
          key: false, repeat: true, default: [], collect: "object",
          pattern: [{ name: "name", type: "word" }, { lit: "->" }, { name: "to", type: "word" }, { optional: [{ lit: "via" }, { name: "via", type: "string" }] }],
          as: "$name: { to: $to.str, via: $via? }",
          error: "A link is `name -> Type`, optionally followed by `via \"column\"`.",
        },
      },
    },
  },
}
