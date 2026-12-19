import type ts from 'typescript'
declare const plugin: {
  transform(input: { source: string; fileName: string; typescript: typeof ts; options: Record<string, string> }): {
    edits: { start: number; end: number; text: string }[]
  }
}
export default plugin
