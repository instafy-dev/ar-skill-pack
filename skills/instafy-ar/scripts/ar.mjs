import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { probe } from './probe.mjs';
import { build, pose, recolor, resize } from './geometry.mjs';
import { check, decode, encode, inspect, limit } from './glb.mjs';

const usage = `node ar.mjs build scene.json model.glb [--versioned | --exact-name]
node ar.mjs inspect model.glb [--whole-blob <40hex> | --node-index <N> --expect-blob <40hex>]
node ar.mjs probe model.glb --expect-blob <40hex> --axis z --at-mm 10,20 [--at-mm 15,20]
node ar.mjs resize model.glb copy.glb [--versioned | --exact-name] --expect-blob <40hex> [--width-mm 120] [--height-mm 80] [--depth-mm 20]
node ar.mjs transform model.glb copy.glb [--versioned | --exact-name] [--whole-blob <40hex>] [--color '#ff0000'] [--scale 1.2] [--yaw 45] [--move 0,0.2,0]
node ar.mjs transform model.glb copy.glb [--versioned | --exact-name] --node-index <N> --expect-blob <40hex> --color '#0000ff'
In Instafy chats resize and transform return a versioned path by default. Use the returned path and blob.`;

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
      if (extension === '.glb' && copyTag.test(path)) checkTag(path, blobId(bytes));
      return bytes;
    } finally {
      closeSync(fd);
    }
  });
}

// Bind operations to the exact bytes that will be decoded, including the Git object header.
function blobId(bytes) {
  return createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
}

function verifyBlob(bytes, expected, message) {
  check(/^[0-9a-f]{40}$/i.test(expected), 'Expected a full 40-digit Git blob ID.');
  check(blobId(bytes) === expected.toLowerCase(), message);
}

// Chat links can outlive a workspace save. Keep a short content check in the
// filename so even a new inspection cannot silently adopt replacement bytes.
const copyTag = /\.ar-([0-9a-f]{16})(?=\.glb$)/i;
function checkTag(path, blob) {
  const match = copyTag.exec(path);
  if (match) check(blob.startsWith(match[1].toLowerCase()),
    'The linked copy changed. Stop and ask which saved version to use.');
}

function dimensions(bytes, args) {
  const axes = ['--width-mm', '--height-mm', '--depth-mm'];
  const values = new Map();
  check(args.length >= 4 && args.length % 2 === 0, usage);
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    check(!values.has(key) && (key === '--expect-blob' || axes.includes(key)), usage);
    values.set(key, args[i + 1]);
  }
  verifyBlob(bytes, values.get('--expect-blob'), 'Saved model changed. Reopen it before resizing.');
  return axes.map(key => {
    if (!values.has(key)) return undefined;
    const text = values.get(key);
    const mm = Number(text);
    check(/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text) && mm >= 0.001 && mm <= 10000000,
      'Use decimal dimensions from 0.001 to 10000000 millimetres.');
    return mm / 1000;
  });
}

function options(bytes, args, inspecting) {
  const values = {};
  check((inspecting || args.length > 0) && args.length % 2 === 0, usage);
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    check(!(flag in values), usage);
    if (['--node-index', '--expect-blob', '--whole-blob'].includes(flag) || (!inspecting && flag === '--color')) {
      values[flag] = args[i + 1];
      continue;
    }
    check(!inspecting && ['--scale', '--yaw', '--move'].includes(flag), usage);
    const numbers = args[i + 1].split(',').map(s => {
      check(s.trim().length && Number.isFinite(Number(s)), 'Expected finite numbers.');
      return Number(s);
    });
    check(numbers.length === (flag === '--move' ? 3 : 1), usage);
    values[flag] = flag === '--move' ? numbers : numbers[0];
  }
  let nodeIndex;
  if ('--whole-blob' in values) {
    check(!('--node-index' in values || '--expect-blob' in values) && (inspecting || args.length > 2), usage);
    verifyBlob(bytes, values['--whole-blob'], 'Saved model changed. Reopen the intended copy before continuing.');
  } else if ('--node-index' in values || '--expect-blob' in values) {
    check('--node-index' in values && '--expect-blob' in values,
      'A part selection requires both --node-index and --expect-blob.');
    check(inspecting || (args.length === 6 && '--color' in values),
      'A part edit requires exactly --node-index, --expect-blob and --color.');
    check(/^(0|[1-9]\d*)$/.test(values['--node-index']), 'Expected a zero-based glTF node index.');
    nodeIndex = Number(values['--node-index']);
    verifyBlob(bytes, values['--expect-blob'], 'Selected model changed. Reopen it and select the part again.');
  }
  return { values, nodeIndex };
}

// Match Studio's part selector. Only the original node index identifies the
// part. A model's notes can describe a completely different node.
function selectedPart(nodes, nodeIndex) {
  check(Number.isSafeInteger(nodeIndex) && nodes[nodeIndex]?.mesh !== undefined,
    'Select a glTF node with its own mesh in this model.');
  function displayName(node, index) {
    const name = typeof node.name === 'string' && node.name.trim().replace(/ +/g, ' ');
    return name && name.length <= 48 && /\p{L}/u.test(name) && !/[a-z0-9_-]{20,}/i.test(name)
      && /^[\p{L}\p{M}\p{N} _.,’'&()—–-]+$/u.test(name) ? name : 'Part ' + (index + 1);
  }
  const label = displayName(nodes[nodeIndex], nodeIndex);
  const duplicate = nodes.some((node, i) => i !== nodeIndex && node.mesh !== undefined && displayName(node, i) === label);
  return { nodeIndex, label: duplicate ? label + ' · ' + (nodeIndex + 1) : label };
}

function transform(bytes, { values, nodeIndex }) {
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

function run([command, input, ...args]) {
  if (command === '--help') return console.log(usage);
  if (command === 'probe' && input) {
    const points = [];
    let expected, axis;
    check(args.length % 2 === 0, usage);
    for (let i = 0; i < args.length; i += 2) {
      const key = args[i], value = args[i + 1];
      if (key === '--at-mm') points.push(value);
      else if (key === '--axis' && axis === undefined) axis = value;
      else if (key === '--expect-blob' && expected === undefined) expected = value;
      else throw new Error(usage);
    }
    const original = read(input, '.glb', limit);
    verifyBlob(original, expected, 'Saved model changed. Reopen it before measuring.');
    const result = probe(decode(original), axis, points);
    return console.log(JSON.stringify({ path: input, blob: expected.toLowerCase(), ...result }));
  }
  let output = command === 'inspect' ? undefined : args.shift();
  // Only edits in a conversation change the default. Keep builds and standalone
  // scripts compatible with callers that read a fixed filename.
  const naming = args.filter(arg => arg === '--versioned' || arg === '--exact-name');
  if (naming.length) {
    check(naming.length === 1 && output?.toLowerCase().endsWith('.glb'), usage);
    args.splice(args.indexOf(naming[0]), 1);
  }
  const chatEdit = (command === 'resize' || command === 'transform') && process.env.INSTAFY_CONVERSATION_ID?.trim();
  const versioned = naming.length ? naming[0] === '--versioned' : Boolean(chatEdit);
  let bytes, selection, targets;
  if (command === 'build' && input && output && !args.length) {
    const recipe = new TextDecoder('utf-8', { fatal: true }).decode(read(input, '.json', 256 * 1024));
    bytes = encode(build(JSON.parse(recipe)));
  } else if (command === 'resize' && input && output) {
    const original = read(input, '.glb', limit);
    targets = dimensions(original, args);
    bytes = encode(resize(decode(original), targets));
  } else if (input && (command === 'inspect' || (command === 'transform' && output))) {
    bytes = read(input, '.glb', limit);
    selection = options(bytes, args, command === 'inspect');
    if (output) bytes = encode(transform(bytes, selection));
  } else {
    throw new Error(usage);
  }
  const model = decode(bytes);
  const summary = inspect(model, targets);
  if (selection?.nodeIndex !== undefined) {
    delete summary.notes;
    summary.selectedPart = selectedPart(model.doc.nodes, selection.nodeIndex);
  }
  // A fresh inspection cannot establish which bytes an earlier chat promised.
  // Only return a new identity for a successful write or an already verified read.
  const verified = selection && (selection.nodeIndex !== undefined || '--whole-blob' in selection.values);
  const blob = output || verified ? blobId(bytes) : undefined;
  if (output) {
    if (versioned) output = output.replace(copyTag, '').slice(0, -4) + '.ar-' + blob.slice(0, 16) + '.glb';
    checkTag(output, blob);
    localFile(output, '.glb', name => writeFileSync(name, bytes, { flag: 'wx', mode: 0o600 }));
  }
  console.log(JSON.stringify({ path: output || input, blob, ...summary }));
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error(error.code === 'EEXIST' ? 'Choose a new output file. Existing files are never replaced.'
    : error instanceof SyntaxError ? 'Invalid JSON in the input file.' : error.message);
  process.exitCode = 1;
}
