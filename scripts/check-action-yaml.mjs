import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const files = ['action.yml', '.github/workflows/mockreel-demo.yml',
  ...readdirSync(new URL('examples/workflows/', root)).filter(file => file.endsWith('.yml')).map(file => `examples/workflows/${file}`),
];

// Parse the subset used here: indented maps and lists, simple scalars, and literal/folded blocks.
function parse(file) {
  const lines = readFileSync(new URL(file, root), 'utf8').split(/\r?\n/).flatMap((line, index) => {
    const indent = line.match(/^ */)[0].length;
    const content = line.slice(indent);
    if (!content || content.startsWith('#')) return [];
    const record = { indent, content, line: index + 1 };
    return content.startsWith('- ')
      ? [{ ...record, content: '-' }, { ...record, indent: indent + 2, content: content.slice(2) }]
      : [record];
  });
  let cursor = 0;
  const error = (record, message) => new Error(`${file}:${record.line}: ${message}`);
  function scalar(value, record) {
    if (/^'.*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'");
    if (/^".*"$/.test(value)) return JSON.parse(value);
    if (/^\[[\w,-]+\]$/.test(value)) return value.slice(1, -1).split(',');
    if (/^[\t!@&*"'[{\]}|>%`]/.test(value) || /:(?:\s|$)/.test(value)) throw error(record, 'Invalid or unsupported scalar');
    return value;
  }
  function block(indent) {
    const first = lines[cursor];
    if (first.content !== '-' && !/^[\w-]+:/.test(first.content)) {
      cursor++;
      return scalar(first.content, first);
    }
    const sequence = first.content === '-';
    const result = sequence ? [] : Object.create(null);
    while (cursor < lines.length && lines[cursor].indent === indent) {
      const record = lines[cursor++];
      if (sequence) {
        if (record.content !== '-' || lines[cursor]?.indent !== indent + 2) throw error(record, 'Expected a list item');
        result.push(block(indent + 2));
        continue;
      }
      const match = /^([\w-]+):(?: +(.*))?$/.exec(record.content);
      if (!match) throw error(record, 'Expected a mapping key');
      const [, key, value] = match;
      if (Object.hasOwn(result, key)) throw error(record, `Duplicate key "${key}"`);
      if (value === '|' || value === '>-') {
        const body = cursor;
        while (lines[cursor]?.indent > indent) cursor++;
        if (cursor === body) throw error(record, 'Expected an indented block');
        result[key] = lines.slice(body, cursor).map(line => line.content).join(value === '|' ? '\n' : ' ');
      } else if (value === undefined && lines[cursor]?.indent > indent) {
        if (lines[cursor].indent !== indent + 2) throw error(lines[cursor], 'Unexpected indentation');
        result[key] = block(indent + 2);
      } else {
        result[key] = value === undefined ? null : scalar(value, record);
      }
    }
    return result;
  }
  assert.equal(lines[0]?.indent, 0, file);
  const document = block(0);
  if (cursor !== lines.length) throw error(lines[cursor], 'Unexpected indentation');
  return document;
}

for (const file of files) {
  const document = parse(file);
  if (file === 'action.yml') {
    assert.equal(document.runs.using, 'composite');
    for (const step of document.runs.steps) if (step.run) assert.equal(step.shell, 'bash');
  } else {
    assert.ok(document.on && document.permissions && document.jobs, `${file} needs triggers, permissions, and jobs`);
  }
  console.log(`Checked ${file}`);
}
