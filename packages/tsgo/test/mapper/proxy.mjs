#!/usr/bin/env node
// Test content mapper for the patched tsgo. It forwards the stock protocol
// (initialize, openProject, transform, closeProject) to the existing Go
// mapper, $VIBELANG_GO_MAPPER or ./vibelang-mapper beside this file, and
// answers the patch's extension methods itself:
//
//   checkFile      asks the host queryType for the type at `answer` and adds
//                  a warning TSGO9001 naming it, with a fix; replaces any
//                  TS2322 with an error TSGO9002.
//   transformEmit  prefixes declaration output with a marker comment and
//                  renames `__rewriteMe` to `rewritten`; leaves JavaScript.
//
// JSON-RPC 2.0 over stdio with Content-Length framing, as internal/contentmapper.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const goMapper = process.env.VIBELANG_GO_MAPPER || join(here, 'vibelang-mapper');

export function encode(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]);
}

export function decoder(onMessage) {
  let buffer = Buffer.alloc(0);
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const header = buffer.subarray(0, end).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) throw new Error(`proxy: bad frame header ${JSON.stringify(header)}`);
      const length = Number(match[1]);
      if (buffer.length < end + 4 + length) return;
      onMessage(JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString('utf8')));
      buffer = buffer.subarray(end + 4 + length);
    }
  };
}

const toHost = (message) => process.stdout.write(encode({ jsonrpc: '2.0', ...message }));
const pending = new Map();
let nextId = 0;
function callHost(method, params) {
  const id = `proxy-${++nextId}`;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    toHost({ id, method, params });
  });
}

async function checkFile(params) {
  const result = { diagnostics: [], replaceDiagnostics: [] };
  for (const d of params.diagnostics) {
    if (d.code === 2322) {
      result.replaceDiagnostics.push({
        index: d.index,
        replacement: { messageText: `checkFile replaced TS2322: ${d.messageText}`, start: d.start, length: d.length, code: 9002, category: 'error' },
      });
    }
  }
  const text = originals.get(params.fileName) ?? '';
  const offset = text.search(/\banswer\b/);
  if (offset >= 0) {
    const type = await callHost('queryType', {
      fileName: params.fileName, projectHandle: params.projectHandle, kind: 'typeAtOffset', offset, originalOffset: true,
    });
    const files = (params.projectFileNames ?? []).length;
    result.diagnostics.push({
      messageText: `checkFile: answer has type ${type.found ? type.typeString : '<none>'} (${files} project files)`,
      start: offset, length: 'answer'.length, code: 9001, category: 'warning',
      fixes: [{ description: 'Rename answer to result', edits: [{ start: offset, length: 6, newText: 'result' }] }],
    });
  }
  return result;
}

function transformEmit(params) {
  if (params.kind !== 'dts') return null;
  return { text: `// transformEmit: ${params.outputFileName.split('/').pop()}\n${params.text.replaceAll('__rewriteMe', 'rewritten')}` };
}

// transform requests carry the original text; checkFile does not, so keep it.
const originals = new Map();

async function local(message) {
  try {
    const result = message.method === 'checkFile' ? await checkFile(message.params) : transformEmit(message.params);
    toHost({ id: message.id, result });
  } catch (error) {
    toHost({ id: message.id, error: { code: -32603, message: String(error?.message ?? error) } });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const child = spawn(goMapper, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  child.on('exit', (code) => process.exit(code ?? 1));
  child.stdout.on('data', decoder((message) => toHost(message)));
  process.stdin.on('end', () => child.stdin.end());
  process.stdin.on('data', decoder((message) => {
    if (message.method === 'checkFile' || message.method === 'transformEmit') {
      void local(message);
    } else if (!message.method && pending.has(message.id)) {
      const p = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) p.reject(new Error(message.error.message));
      else p.resolve(message.result);
    } else {
      if (message.method === 'transform') originals.set(message.params.fileName, message.params.content);
      child.stdin.write(encode(message));
    }
  }));
}
