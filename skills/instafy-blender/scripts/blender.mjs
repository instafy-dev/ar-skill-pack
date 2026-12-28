// Only the explicit bpy command accepts code, via stdin. Records and recipes are data.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  existsSync,
  constants as c,
  openSync,
  closeSync,
  writeFileSync as write,
  fstatSync,
  mkdtempSync,
  rmSync,
  realpathSync,
  lstatSync,
  unlinkSync,
  readSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { captureParent, undo, verifiedPair } from "./undo.mjs";
const hash = (b) =>
  createHash("sha1")
    .update("blob " + b.length + "\0")
    .update(b)
    .digest("hex");
const fail = (message) => {
  throw Error(message);
};
const required = (ok, message) => {
  if (!ok) fail(message);
};
const root = realpathSync(".");
const fileName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;
const mib = 1024 ** 2;
function input(name, extension, limit, dir = root) {
  required(
    fileName.test(name) && name.endsWith(extension),
    "Use a simple " + extension + " filename at the workspace root.",
  );
  const fd = openSync(join(dir, name), c.O_RDONLY | c.O_NOFOLLOW | c.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    required(
      s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= limit,
      "Expected a single, bounded local file.",
    );
    const b = Buffer.alloc(s.size);
    let offset = 0;
    while (offset < b.length) {
      const n = readSync(fd, b, offset, b.length - offset, null);
      required(n > 0, "Input changed during read.");
      offset += n;
    }
    return b;
  } finally {
    closeSync(fd);
  }
}
const managed = "/opt/instafy/skill-packs/instafy-blender";
const pack = realpathSync(fileURLToPath(new URL("../", import.meta.url)));

async function prepare(folder, projectCache = false) {
  const platform = process.platform + "-" + process.arch;
  required(["linux-arm64", "linux-x64"].includes(platform), "Unsupported Blender worker architecture.");
  const cache = process.env.INSTAFY_CACHE_DIR;
  const args = ["-I", "-B", join(pack, "scripts/prepare.py"), platform];
  if (projectCache) args.push("--project-cache");
  const child = spawn("/usr/bin/python3", args, {
    cwd: folder,
    detached: true,
    env: {
      PATH: "/usr/bin:/bin",
      DPKG_DEB_THREADS_MAX: "1",
      ...(cache && isAbsolute(cache) && cache !== root && !cache.startsWith(root + "/")
        ? { INSTAFY_CACHE_DIR: cache } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "", error = "", stopped;
  child.stdout.on("data", chunk => { out = (out + chunk).slice(0, 2048); });
  child.stderr.on("data", chunk => { error = (error + chunk).slice(0, 512); });
  function stop(message) {
    stopped = message;
    if (child.pid && child.exitCode === null) {
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }
  }
  const cancel = () => stop("Blender setup cancelled.");
  const timeout = setTimeout(() => stop("Blender setup timed out. Check the worker network."), 240000);
  for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, cancel);
  try {
    const code = await new Promise((ok, no) => {
      child.once("error", no);
      child.once("close", ok);
    });
    if (stopped) fail(stopped);
    required(code === 0, error.trim() || "Could not prepare Blender.");
    return {
      ...JSON.parse(out),
      executable: join(folder, "bin/blender"),
      environment: {
        LD_LIBRARY_PATH: join(folder, "lib"),
        BLENDER_SYSTEM_PYTHON: folder,
        BLENDER_SYSTEM_RESOURCES: join(folder, "bin/4.3"),
      },
    };
  } finally {
    clearTimeout(timeout);
    for (const sig of ["SIGTERM", "SIGINT"]) process.off(sig, cancel);
  }
}

async function binary(folder, projectCache) {
  const override = process.env.BLENDER_BIN;
  const candidates = override
    ? [override]
    : [
        "/Applications/Blender.app/Contents/MacOS/Blender",
        "/usr/bin/blender",
        "/usr/local/bin/blender",
        "/opt/blender/blender",
        "/opt/homebrew/bin/blender",
      ];
  for (const name of candidates) {
    if (!isAbsolute(name)) continue;
    try {
      const path = realpathSync(name);
      if (path === root || path.startsWith(root + "/") || !lstatSync(path).isFile()) continue;
      accessSync(path, c.X_OK);
      return { executable: path, cache: "local" };
    } catch {}
  }
  if (!override && projectCache) {
    required(!existsSync("/usr/local/share/instafy-tools"),
      "This machine uses operator-managed tools. Ask for the included Blender skill.");
    return prepare(folder, true);
  }
  if (!override && pack === managed && existsSync(join(pack, ".instafy-pack.json"))) {
    // A configured operator catalog is authoritative even when unavailable.
    if (!existsSync("/usr/local/share/instafy-tools")) return prepare(folder);
    const { resolvePackTool } = await import("./client.mjs");
    return resolvePackTool(new URL("../", import.meta.url), "blender");
  }
  fail(
    "Blender unavailable on this runtime. Install Blender 4.5 LTS or 4.3.2 on the selected runtime or set BLENDER_BIN to its trusted absolute executable outside this workspace.",
  );
}
async function run(folder, program, environment, author = false) {
  const worker = join(pack, "scripts", author ? "author.py" : "scene.py");
  const child = spawn(
    program,
    [
      "--background",
      "--factory-startup",
      "--disable-autoexec",
      "--offline-mode",
      "--threads",
      "2",
      "--python-exit-code",
      "2",
      "--python",
      worker,
    ],
    {
      cwd: folder,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: folder,
        TMPDIR: folder,
        LANG: "en_US.UTF-8",
        ...environment,
        BLENDER_USER_RESOURCES: join(folder, "user"),
      },
      stdio: "ignore",
    },
  );
  let reason;
  const stop = (message) => {
    reason = message;
    child.kill("SIGKILL");
  };
  const cancel = () => stop("Blender job cancelled.");
  const timer = setTimeout(() => stop("Blender timed out."), 60000);
  for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, cancel);
  try {
    const code = await new Promise((ok, no) => {
      child.once("error", no);
      child.once("close", ok);
    });
    if (reason) fail(reason);
    if (code !== 0) {
      let message = "Blender failed. Check that the selected runtime supports Blender 4.5 LTS or 4.3.2.";
      try {
        message = JSON.parse(input("failure.json", ".json", 4096, folder)).error;
      } catch {}
      fail(message);
    }
    if (!author) return JSON.parse(input("result.json", ".json", mib, folder));
  } finally {
    clearTimeout(timer);
    for (const sig of ["SIGTERM", "SIGINT"]) process.off(sig, cancel);
  }
}
async function pythonSource() {
  required(!process.stdin.isTTY, "Supply the new Blender Python script on stdin.");
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    required(length <= 64 * 1024, "Keep Python input on stdin within 64 KiB.");
    chunks.push(chunk);
  }
  const source = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  required(source.trim() && !source.includes("\0"), "Supply nonempty Python on stdin without NUL bytes.");
  return source;
}
// Publish only under unused names. Roll back only our own files on failure.
function publish(files) {
  const created = [];
  try {
    for (const [path, b] of files) {
      const fd = openSync(path, "wx", 0o600);
      try {
        created.push([path, fstatSync(fd)]);
        write(fd, b);
      } finally {
        closeSync(fd);
      }
    }
  } catch (e) {
    for (const [path, s] of created) {
      try {
        const t = lstatSync(path);
        if (t.ino === s.ino && t.dev === s.dev) unlinkSync(path);
      } catch {}
    }
    if (e.code === "EEXIST") fail("Output already exists. Choose a new name.");
    throw e;
  }
}
// An editable preview is one exact saved trio. Derive paths from the selected file,
// never from the contents of the scene record.
function selectedPart(args) {
  const [action, path, expected, rawIndex, value, parent, resize] = args;
  const preview = input(path, ".glb", 12 * mib);
  required(hash(preview) === expected, "Preview changed. Refresh and reselect.");
  // Only a read-only replay of a verified pair can recover a pick from an older save.
  const recover = action === "repeat-size" && args.length === 7 && rawIndex === "from-record";
  required(recover || /^(0|[1-9][0-9]?)$/.test(rawIndex), "Use an original node index.");
  const stem = path.slice(0, -4),
    scene = stem + ".blend",
    record = stem + ".scene.json";
  const bytes = input(record, ".scene.json", 64 * 1024);
  const meta = JSON.parse(bytes);
  required(
    meta?.glb?.path === path &&
      meta.glb.blob === expected &&
      meta.blend?.path === scene &&
      Array.isArray(meta.parts) &&
      meta.parts.length <= 96,
    "No matching editable scene. Refresh and reselect.",
  );
  const entries = meta.parts.filter(p => recover ? p?.name === meta.selection?.name : p?.nodeIndex === Number(rawIndex));
  const { name, nodeIndex } = entries[0] ?? {};
  required(
    entries.length === 1 &&
      Number.isInteger(nodeIndex) &&
      typeof name === "string" &&
      meta.parts.filter((p) => p?.name === name).length === 1,
    "Select one unambiguous node in the saved preview.",
  );
  const selection = { blob: expected, nodeIndex, name };
  if (action === "repeat-size") {
    const pair = verifiedPair(path, expected, value, parent, { input, hash, required });
    const { selection: prior, followUp } = pair.active;
    required(hash(bytes) === value && prior?.name === name && Number.isInteger(prior.nodeIndex) &&
      (followUp === undefined || (!recover && followUp?.blob === expected && followUp.nodeIndex === nodeIndex)) &&
      Array.isArray(pair.active.editedParts) && pair.active.editedParts.includes(name),
      "Select the same part in the immediately resized copy.");
    return {
      scene, sourceBlob: meta.blend.blob, selection, recheck: pair.recheck,
      previous: { selection: prior, blend: pair.blend },
      request: { related: JSON.parse(input(resize, ".json", 64 * 1024)) },
    };
  }
  let change;
  if (action === "part-scope") {
    change = null;
  } else if (action === "recolor-part") {
    required(/^#[0-9a-f]{6}$/i.test(value), "Use a #RRGGBB color.");
    change = { color: value };
  } else {
    change = JSON.parse(input(value, ".json", 64 * 1024));
    if (change?.groups && change.diameterFactor !== undefined && !("scope" in change)) {
      fail("For remaining assemblies use repeat-size for both inspection and saving. For a new group edit check part-scope first.");
    }
    const fields = ["size", "sizeFactor", "shape", "profile", "bevel", "center", "rotation", "color", "metallic", "roughness"];
    required(
      change && typeof change === "object" && !Array.isArray(change) &&
        Object.keys(change).length > 0 &&
        ("scope" in change || Object.keys(change).every(key => fields.includes(key))),
      "Use one selected part change without a name, scale or additions.",
    );
  }
  return {
    scene,
    sourceBlob: meta.blend.blob,
    selection,
    request: change === null || "scope" in change ? { related: change } : { changes: [{ ...change, name }] },
    recheck: () =>
      required(
        hash(input(path, ".glb", 12 * mib)) === expected &&
          bytes.equals(input(record, ".scene.json", 64 * 1024)),
        "Selection changed while editing. Refresh and reselect.",
      ),
  };
}
async function main(args) {
  const projectCache = args[0] === "--project-cache";
  if (projectCache) {
    required(pack === join(root, ".agents/skills/instafy-blender"),
      "Use --project-cache only from the root of a space with the imported Blender skill.");
    args = args.slice(1);
  }
  const [action] = args;
  if (action === "undo") return undo(args, { input, hash, required, fileName, publish });
  const native = action === "bpy",
    repeat = action === "repeat-size",
    inspect = action === "part-scope" || (repeat && args.length === 7),
    build = action === "build" || (native && args.length === 2),
    doctor = action === "doctor",
    part = action === "recolor-part" || action === "change-part";
  required(
    (doctor && args.length === 1) ||
      (action === "build" && args.length === 3) ||
      (native && (args.length === 2 || args.length === 4)) ||
      (part && args.length === 6) || (action === "part-scope" && args.length === 4) ||
      (repeat && (args.length === 7 || args.length === 8)) ||
      (action === "revise" && args.length === 5),
    "See --help for supported Blender commands and arguments.",
  );
  const stem = args.at(-1);
  if (!doctor && !inspect) required(fileName.test(stem + ".scene.json"), "Choose a short output name without folders.");
  const selected = part || inspect || repeat ? selectedPart(args) : null;
  const sourcePath = selected?.scene ?? args[1],
    sourceBlob = selected ? selected.sourceBlob : args[2];
  const job = { action: inspect ? "part-scope" : part || repeat || native ? "revise" : action };
  if (selected) job.selection = selected.selection;
  if (repeat) job.previousSelection = selected.previous.selection;
  let source, parentRecordBlob, script;
  if (!doctor) {
    if (native) {
      script = await pythonSource();
      job.request = { changes: [] };
      job.authored = true;
    } else {
      job.request = selected?.request ?? JSON.parse(input(args.at(-2), ".json", 64 * 1024));
    }
    if (!build) {
      source = input(sourcePath, ".blend", 16 * mib);
      required(
        hash(source) === sourceBlob,
        "Scene changed. Review the saved source and refresh the preview.",
      );
      if (job.action === "revise") {
        parentRecordBlob = repeat ? args[4] : captureParent(sourcePath, sourceBlob, { input, hash, blend: source });
        if (native) required(parentRecordBlob, "Use a saved scene with a matching record and preview.");
      }
    }
  }
  const folder = mkdtempSync(join(pack === managed || projectCache ? "/tmp" : tmpdir(), "instafy-blender-"));
  try {
    const { executable, environment, ...tool } = await binary(folder, projectCache);
    // Reopen the draft in a fresh Blender process. Author code never runs in
    // the validator or supplies the preview, node mapping or scene record.
    let scene = source;
    if (native) {
      const draft = mkdtempSync(join(folder, "author-"));
      if (source) write(join(draft, "source.blend"), source, { mode: 0o600 });
      write(join(draft, "model.py"), script, { mode: 0o600 });
      await run(draft, executable, environment, true);
      scene = input("draft.blend", ".blend", 16 * mib, draft);
    }
    if (scene) write(join(folder, "source.blend"), scene, { mode: 0o600, flag: "wx" });
    if (repeat) write(join(folder, "previous.blend"), selected.previous.blend, { mode: 0o600 });
    write(join(folder, "job.json"), JSON.stringify(job), { mode: 0o600 });
    const result = await run(folder, executable, environment);
    if (doctor)
      return {
        ...result,
        runtime: { platform: process.platform, architecture: process.arch, ...(environment ? {} : { executable }), ...tool },
      };
    if (inspect) {
      selected.recheck();
      required(hash(input(sourcePath, ".blend", 16 * mib)) === sourceBlob, "Scene changed. Refresh and reselect.");
      const nextWrite = repeat ? {
        args: args.with(3, String(selected.selection.nodeIndex)),
        resize: { ...selected.request.related, groups: result.groups },
        instructions: "Verify the remaining parts and count. Replace the resize JSON with nextWrite.resize exactly, omitting scope. Run repeat-size again using nextWrite.args with an unused output stem appended. Never switch to change-part.",
      } : undefined;
      return { nextWrite, ...result, selection: selected.selection };
    }
    const files = [];
    for (const [ext, limit] of [
      ["blend", 16],
      ["glb", 12],
    ]) {
      const path = join(folder, "scene." + ext),
        stat = lstatSync(path);
      required(
        stat.isFile() && stat.size > 0 && stat.size <= limit * mib,
        "Output exceeds this workspace or preview limit.",
      );
      const bytes = input("scene." + ext, "." + ext, limit * mib, folder),
        name = stem + "." + ext;
      result[ext] = { path: name, blob: hash(bytes), bytes: bytes.length };
      files.push([name, bytes]);
    }
    if (source) {
      required(
        hash(input(sourcePath, ".blend", 16 * mib)) === sourceBlob,
        "Scene changed while editing. Reopen the latest version.",
      );
      selected?.recheck();
      result.parentBlob = sourceBlob;
      if (parentRecordBlob) {
        required(parentRecordBlob === captureParent(sourcePath, sourceBlob, { input, hash, blend: source }),
          "Parent record or preview changed during the edit. Reopen the latest version.");
        result.parentRecordBlob = parentRecordBlob;
      }
      if (selected) {
        result.selection = selected.selection;
        // A later worker may receive just the saved trio. Use the new export's
        // index, never the index of the part on the preceding preview.
        const next = result.parts.find(p => p.name === selected.selection.name);
        if (next) result.followUp = { blob: result.glb.blob, nodeIndex: next.nodeIndex };
      }
    }
    files.push([stem + ".scene.json", Buffer.from(JSON.stringify(result, null, 2) + "\n")]);
    required(files.at(-1)[1].length <= 64 * 1024, "Scene record exceeds the 64 KiB limit.");
    publish(files);
    return { ...result, provisioning: tool };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
const repeatHelp = [
  "  scene-edit repeat-size CURRENT.glb EXPECTED_GIT_BLOB NODE_INDEX EXPECTED_RECORD_BLOB PARENT.glb RESIZE.json [OUTPUT]",
  "    Inspect without OUTPUT using only diameterFactor and anchor. Verify the untouched matches.",
  "    Save nextWrite.resize as RESIZE.json without scope. Repeat nextWrite.args with an unused OUTPUT appended.",
  "    For an older save without a follow-up pick, only inspection accepts from-record in place of NODE_INDEX.",
];
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--pack-dir") {
  console.log(pack);
} else if (args.length === 2 && args[0] === "repeat-size" && ["--help", "-h"].includes(args[1])) {
  console.log(repeatHelp.join("\n"));
} else if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
  console.log([
    "Instafy Blender — run from the workspace root with unused output names.",
    "  blend-scene doctor",
    "  blend-scene bpy [SOURCE.blend EXPECTED_GIT_BLOB] OUTPUT < freshly-authored-python",
    "    Supply trusted Python on stdin. Starts empty or edits a verified save. See references/bpy.md.",
    "  blend-scene build RECIPE.json OUTPUT",
    "  blend-scene revise SOURCE.blend EXPECTED_GIT_BLOB CHANGES.json OUTPUT",
    "    CHANGES.json can include scale [x,y,z] factors, changes to named parts and add for new parts.",
    "    Build or revise with placement {axis, mm, basis} for a grounded, proportionally sized AR model.",
    "    Use placement.fixedMm for additional absolute dimensions. See references/photo.md for joints and finishes.",
    "  blend-scene undo CURRENT.glb EXPECTED_PREVIEW_BLOB EXPECTED_RECORD_BLOB PARENT.glb OUTPUT",
    "    Use the current preview and scene record IDs from the saved revision and an unused output name.",
    "  scene-edit part-scope PREVIEW.glb EXPECTED_GIT_BLOB NODE_INDEX",
    "    Inspect related parts before an explicit assembly or matching-set edit. See SKILL.md.",
    ...repeatHelp,
    "  scene-edit change-part PREVIEW.glb EXPECTED_GIT_BLOB NODE_INDEX CHANGE.json OUTPUT",
    "    For one mesh, use size in mm or sizeFactor, shape, profile, bevel, center, rotation, color, metallic or roughness. Omit name.",
    "    For a whole wheel, use scope 'assembly' with only the first verified part-scope group. See references/assemblies.md.",
    "  scene-edit recolor-part PREVIEW.glb EXPECTED_GIT_BLOB NODE_INDEX '#RRGGBB' OUTPUT",
    "For a trusted Linux space import, use node .agents/skills/instafy-blender/scripts/blender.mjs --project-cache before the action to allow verified Debian downloads.",
    "See SKILL.md and examples/ inside the directory printed by --pack-dir.",
  ].join("\n"));
} else {
  main(args)
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((e) => {
      console.error(
        JSON.stringify({ error: e.code === "ELOOP" ? "Choose a regular file, not a link." : e.message }),
      );
      process.exitCode = 1;
    });
}
