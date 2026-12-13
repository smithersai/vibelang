// Keep the required side effects here. Bundlers can then discard unused
// re-exports (including Effect Schema) from the side-effect-free module.
import "./version.js"
import "./custom-matcher-symbol.js"
export * from "./core-exports.js"
