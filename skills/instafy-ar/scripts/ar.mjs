import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { build, pose, recolor } from './geometry.mjs';
import { check, decode, encode, inspect, limit } from './glb.mjs';

const usage = `node ar.mjs build scene.json model.glb
node ar.mjs inspect model.glb
node ar.mjs transform model.glb copy.glb [--color '#ff0000'] [--scale 1.2] [--yaw 45] [--move 0,0.2,0]
node ar.mjs transform model.glb copy.glb --node-index <N> --expect-blob <40hex> --color '#0000ff'`;

// Resolve parent directories first, then open a single filename in the checked directory.
// The CLI runs synchronously in its own process. Neither input nor output may follow links.
function localFile(path, extension, action) {
  check(typeof path === 'string' && !/[\\:\x00-\x1f]/.test(path) && path.toLowerCase().endsWith(extension),
    `Use a relative ${extension} file path with forward slashes.`);
  const root = process.cwd();
  const parts = path.split('/');
  check(parts.every(p => p && p !== '..' && p.toLowerCase() !== '.git'), 'Use a file inside this workspace.');
  const leaf = parts.pop();
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    check(lstatSync(dir).isDirectory(), 'Expected existing directories without symlinks.');
  }
  try {
    process.chdir(dir);
    check(relative(root, process.cwd()) === relative(root, dir), 'Directory changed while opening file.');
    return action(leaf);
  } finally {
    process.chdir(root);
  }
}

function read(path, extension, maxBytes) {
  return localFile(path, extension, name => {
    check(lstatSync(name).isFile(), 'Expected a regular file without symlinks.');
    const fd = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      check(stat.isFile() && stat.nlink === 1 && stat.size <= maxBytes,
        `Expected a regular file without hard links, up to ${maxBytes} bytes.`);
      const bytes = Buffer.alloc(stat.size);
      for (let offset = 0; offset < stat.size;) {
        const n = readSync(fd, bytes, offset, stat.size - offset);
        check(n > 0, 'File changed during read.');
        offset += n;
      }
      return bytes;
    } finally {
      closeSync(fd);
    }
  });
}

function transform(bytes, args) {
  const values = {};
  check(args.length > 0 && args.length % 2 === 0, usage);
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    check(!(flag in values), usage);
    if (['--color', '--node-index', '--expect-blob'].includes(flag)) {
      values[flag] = args[i + 1];
      continue;
    }
    check(['--scale', '--yaw', '--move'].includes(flag), usage);
    const numbers = args[i + 1].split(',').map(s => {
      check(s.trim().length && Number.isFinite(Number(s)), 'Expected finite numbers.');
      return Number(s);
    });
    check(numbers.length === (flag === '--move' ? 3 : 1), usage);
    values[flag] = flag === '--move' ? numbers : numbers[0];
  }
  let nodeIndex;
  if ('--node-index' in values || '--expect-blob' in values) {
    check(args.length === 6 && '--node-index' in values && '--expect-blob' in values && '--color' in values,
      'A part edit requires exactly --node-index, --expect-blob and --color.');
    check(/^(0|[1-9]\d*)$/.test(values['--node-index']), 'Expected a zero-based glTF node index.');
    nodeIndex = Number(values['--node-index']);
    check(/^[0-9a-f]{40}$/i.test(values['--expect-blob']), 'Expected a full 40-digit Git blob ID.');
    // Hash the same bytes we decode, including the Git object header.
    const oid = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    check(oid === values['--expect-blob'].toLowerCase(), 'Selected model changed. Reopen it and select the part again.');
  }
  const model = decode(bytes);
  inspect(model);
  const { doc } = model;
  if ('--color' in values) recolor(doc, values['--color'], nodeIndex);
  if ('--move' in values || '--yaw' in values || '--scale' in values) {
    const root = pose(values['--move'], values['--yaw'], values['--scale']);
    root.children = doc.scenes[0].nodes;
    doc.scenes[0].nodes = [doc.nodes.push(root) - 1];
  }
  return model;
}

function run([command, input, output, ...args]) {
  if (command === '--help') return console.log(usage);
  let bytes;
  if (command === 'build' && input && output && !args.length) {
    const recipe = new TextDecoder('utf-8', { fatal: true }).decode(read(input, '.json', 256 * 1024));
    bytes = encode(build(JSON.parse(recipe)));
  } else if (command === 'transform' && input && output) {
    bytes = encode(transform(read(input, '.glb', limit), args));
  } else if (command === 'inspect' && input && output === undefined) {
    bytes = read(input, '.glb', limit);
  } else {
    throw new Error(usage);
  }
  const summary = inspect(decode(bytes));
  if (output) localFile(output, '.glb', name => writeFileSync(name, bytes, { flag: 'wx', mode: 0o600 }));
  console.log(JSON.stringify({ path: output || input, ...summary }));
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error(error.code === 'EEXIST' ? 'Choose a new output file. Existing files are never replaced.'
    : error instanceof SyntaxError ? 'Invalid JSON in the input file.' : error.message);
  process.exitCode = 1;
}
