import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./mockreel.mjs', import.meta.url));
const string = { type: 'string', minLength: 1 };
function tool(name, description, properties, required) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}
const tools = [
  tool('render_site', 'Direct a launch film from a website.', {
    url: string, output: string, length: { type: 'number', minimum: 6, maximum: 60 }, music: string, style: { type: 'string', enum: ['product', 'feature'] },
  }, ['url', 'output']),
  tool('render_reel', 'Render an editable reel JSON file.', { reel_json_path: string, output: string }, ['reel_json_path', 'output']),
  tool('render', 'Render a single shot from a file, URL or demo.', {
    input: string, output: string, preset: string, device: string, bg: string, title: { type: 'string' },
  }, ['input', 'output']),
];

function validateArgs(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected a tool arguments object.');
  for (const key of schema.required) if (!Object.hasOwn(args, key)) throw new Error('Missing argument ' + key);
  for (const [key, value] of Object.entries(args)) {
    const rule = Object.hasOwn(schema.properties, key) && schema.properties[key];
    if (!rule || typeof value !== rule.type || (rule.minLength && !value.trim()) || (rule.enum && !rule.enum.includes(value)) ||
      (rule.type === 'number' && !(value >= rule.minimum && value <= rule.maximum))) throw new Error('Invalid argument ' + key);
  }
}

async function render(name, args) {
  const output = resolve(args.output);
  let argv, summary;
  if (name === 'render_site') {
    argv = ['site', args.url];
    summary = 'Rendered website launch film';
  } else if (name === 'render_reel') {
    argv = ['reel', resolve(args.reel_json_path)];
    summary = 'Rendered multi-scene reel';
  } else {
    argv = [args.input === 'demo' || /^https?:\/\//i.test(args.input) ? args.input : resolve(args.input)];
    summary = 'Rendered single shot';
  }
  if (name === 'render_site' && (!URL.canParse(args.url) || !/^https?:\/\//i.test(args.url))) throw new Error('Expected an HTTP(S) website URL.');
  for (const key of ['length', 'music', 'preset', 'device', 'bg', 'title', 'style']) {
    if (args[key] !== undefined) argv.push('--' + key + '=' + String(args[key]));
  }
  argv.push('--out=' + output);
  await new Promise((done, reject) => {
    const child = spawn(process.execPath, [cli, ...argv], { stdio: ['ignore', process.stderr, 'pipe'], windowsHide: true });
    let tail = '';
    child.stderr.on('data', chunk => { process.stderr.write(chunk); tail = (tail + chunk).slice(-2000); });
    child.once('error', reject);
    child.once('close', code => code === 0 ? done() : reject(new Error(tail.trim() || 'Renderer exited with code ' + code)));
  });
  return { content: [{ type: 'text', text: summary + ' · ' + output }], structuredContent: { output, summary } };
}

export async function serveMcp(version) {
  const send = message => new Promise(done => process.stdout.write(JSON.stringify(message) + '\n', done));
  async function handle(line) {
    let req;
    try { req = JSON.parse(line); }
    catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const id = req?.id ?? null;
    const error = (code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
    if (req?.jsonrpc !== '2.0' || typeof req.method !== 'string') return error(-32600, 'Invalid request');
    if (!Object.hasOwn(req, 'id')) return;
    let result;
    switch (req.method) {
      case 'initialize': {
        const requested = req.params?.protocolVersion;
        const protocolVersion = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(requested) ? requested : '2025-11-25';
        result = { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'mockreel', version } };
        break;
      }
      case 'ping': result = {}; break;
      case 'tools/list': result = { tools }; break;
      case 'tools/call': {
        const spec = tools.find(t => t.name === req.params?.name);
        if (!spec) return error(-32602, 'Unknown tool');
        try { validateArgs(spec.inputSchema, req.params.arguments); }
        catch (err) { return error(-32602, err.message); }
        try { result = await render(spec.name, req.params.arguments); }
        catch (err) { result = { isError: true, content: [{ type: 'text', text: err.message }] }; }
        break;
      }
      default: return error(-32601, 'Method not found');
    }
    return send({ jsonrpc: '2.0', id, result });
  }
  const pending = new Set();
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const request = handle(line);
    pending.add(request);
    request.finally(() => pending.delete(request));
  }
  await Promise.all(pending);
}

