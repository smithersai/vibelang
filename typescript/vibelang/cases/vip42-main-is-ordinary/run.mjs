import { calls, main } from "./out/main.js"
await new Promise((resolve) => setTimeout(resolve, 50))
console.log("calls after import:", calls.length)
console.log("main() returns:", main())
