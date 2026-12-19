import { strToU8, zipSync } from 'fflate'
import type { Report } from './analyze.ts'
import type { Project } from './project.ts'

export function archive(project: Project, report: Report, plugin: string) {
  const { config, files, ...analysis } = report
  const json = (data: unknown) => strToU8(JSON.stringify(data, null, 2) + '\n')
  const entries: Record<string, Uint8Array> = {
    'dialect/project.mjs': strToU8(plugin),
    'dialect/vibe.config.json': json(config),
    'analysis.json': json({
      project: project.name, revision: project.revision, mode: project.mode ?? 'example',
      sources: files.map(({ path, count, error }) => ({ path, rewrites: count, verified: !error })),
      manifests: project.manifests.map(file => file.path), ...analysis,
    }),
    'README.txt': strToU8(`VibeLang playground · ${project.name}
${project.revision ?? (project.mode === 'local' ? 'Local working files' : 'Example')}

Compare dialect/ with typescript/. Every included source lowers to the
exact text in typescript/ using project.mjs and vibe.config.json.
See analysis.json for omissions, type references and declared dependencies.
Source preview only. It may contain private data from your files.
No dependencies are installed. Checks cover syntax and text round trips.

For a trusted project, review the plugin and merge its configuration
beside your tsconfig in a separate copy. Keep the original file paths.
Use the modular development compiler described at https://vibelang.sh/setup
and run vibe --noEmit. The legacy npm release cannot load this plugin.
Treat downloaded sources as untrusted. Do not run unreviewed code.\n`),
  }
  for (const file of files) {
    if (file.output === undefined || file.dialect === undefined) continue
    entries['dialect/' + file.path] = strToU8(file.dialect)
    entries['typescript/' + file.path] = strToU8(file.output)
  }
  return zipSync(entries)
}
