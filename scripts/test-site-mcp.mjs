import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';

const folder = resolve('out/site-check');
await mkdir(folder, { recursive: true });
const output = resolve(folder, 'mcp-demo.png');
const child = spawn(process.execPath, ['cli/mockreel.mjs', 'mcp'], { stdio: 'pipe' });
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let stderr = '', id = 0;
child.stderr.on('data', data => stderr += data);
async function request(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
  const line = await lines.next();
  assert.equal(line.done, false, stderr);
  const reply = JSON.parse(line.value);
  assert.equal(reply.id, id);
  assert.equal(reply.jsonrpc, '2.0');
  assert.ok(reply.result, JSON.stringify(reply.error));
  return reply.result;
}
try {
  const init = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
  assert.equal(init.serverInfo.name, 'mockreel');
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  assert.deepEqual(await request('ping'), {});
  assert.deepEqual((await request('tools/list')).tools.map(t => t.name), ['render_site', 'render_reel', 'render']);
  const result = await request('tools/call', { name: 'render', arguments: { input: 'demo', output, preset: 'hero', title: 'Weekday' } });
  assert.equal(result.structuredContent?.output, output, JSON.stringify(result));
  assert.ok(result.structuredContent.summary);
  assert.equal((await readFile(output)).subarray(1, 4).toString(), 'PNG');
  assert.match(stderr, /Rendered/);
  child.stdin.end();
  assert.equal((await lines.next()).done, true);
  console.log('MCP initialize, ping, three tool schemas and demo render passed. ' + output);
} finally { child.kill(); }

