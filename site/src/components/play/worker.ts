import { analyze } from './analyze.ts'
import type { Project } from './project.ts'

self.onmessage = ({ data }: MessageEvent<{ project: Project; id: number }>) => {
  self.postMessage({ report: analyze(data.project), id: data.id })
}
