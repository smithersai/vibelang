import { definitionJsonSchema } from "vibelang-lang"
import { command } from "./row.mjs"

export default command("schema", async ({ io }) => (io.stdout(JSON.stringify(definitionJsonSchema(), null, 2) + "\n"), 0))
