#!/usr/bin/env node
// Pure JS test content mapper for patched tsgo (packages/tsgo/test/e2e.test.mjs).
// Answers the stock protocol (initialize, openProject, transform, closeProject)
// for the small test fixture (`|>` pipes and `effect function ...: T!!`) and
// exercises the patch's extension methods:
//
//   checkFile      asks the host queryType for the type at `answer` and adds
//                  a warning TSGO9001 naming it, with a fix; replaces any
//                  TS2322 with an error TSGO9002.
//   transformEmit  prefixes declaration output with a marker comment and
//                  renames `__rewriteMe` to `rewritten`; leaves JavaScript.
//
// JSON-RPC 2.0 over stdio with Content-Length framing, as internal/contentmapper.
import { fileURLToPath } from 'node:url';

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

// Lower fixture syntax (`lhs |> fn(%)` and `effect function ...: T!! { ... }`)
// with exact verbatim segment mappings back to original offsets.
function transformSource(content) {
  const edits = [];
  if (/\beffect\s+function\b/.test(content)) {
    edits.push({
      start: 0,
      end: 0,
      text: 'import { Effect, $gen, type $PreludeLoaded } from "vibelang-ts-mapper/prelude"; true satisfies $PreludeLoaded;\n',
    });
  }
  for (const m of content.matchAll(/([^\s=;()]+)\s*\|>\s*([A-Za-z_$][\w$]*)\(%\)/g)) {
    edits.push({ start: m.index, end: m.index + m[0].length, text: `${m[2]}(${m[1]})` });
  }
  for (const m of content.matchAll(/\beffect\s+(function\s+[A-Za-z_$][\w$]*\([^)]*\)\s*:\s*)([^!{}\s]+)(!!)(\s*\{)([\s\S]*?)(\n\})/g)) {
    edits.push({
      start: m.index,
      end: m.index + m[0].length,
      text: `${m[1]}Effect.Effect<${m[2]}>${m[4]}\n  return $gen(function* () {${m[5]}\n  })\n}`,
    });
  }
  edits.sort((a, b) => a.start - b.start);

  let out = '';
  const mappings = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start > cursor) {
      const len = edit.start - cursor;
      mappings.push([out.length, len, cursor, len, 0]);
      out += content.slice(cursor, edit.start);
    }
    if (edit.text.length > 0 && edit.end > edit.start) {
      mappings.push([out.length, edit.text.length, edit.start, edit.end - edit.start, 1]);
    }
    out += edit.text;
    cursor = edit.end;
  }
  if (cursor < content.length) {
    const len = content.length - cursor;
    mappings.push([out.length, len, cursor, len, 0]);
    out += content.slice(cursor);
  }
  return { text: out, extension: '.ts', mappings };
}

const originals = new Map();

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

async function handle(message) {
  try {
    let result;
    switch (message.method) {
      case 'initialize': {
        const offered = message.params?.positionEncodings ?? [];
        const positionEncoding = offered.includes('utf-16') ? 'utf-16' : 'utf-8';
        result = { positionEncoding, diagnosticSource: 'TSGO' };
        break;
      }
      case 'openProject':
        result = { configIdentity: 'tsgo-test-mapper-v1', watchedFiles: [] };
        break;
      case 'closeProject':
        result = null;
        break;
      case 'transform':
        originals.set(message.params.fileName, message.params.content);
        result = transformSource(message.params.content);
        break;
      case 'checkFile':
        result = await checkFile(message.params);
        break;
      case 'transformEmit':
        result = transformEmit(message.params);
        break;
      default:
        throw new Error(`unknown method ${message.method}`);
    }
    toHost({ id: message.id, result });
  } catch (error) {
    toHost({ id: message.id, error: { code: -32603, message: String(error?.message ?? error) } });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdin.on('data', decoder((message) => {
    if (message.method) {
      void handle(message);
    } else if (pending.has(message.id)) {
      const p = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) p.reject(new Error(message.error.message));
      else p.resolve(message.result);
    }
  }));
}
