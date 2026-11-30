import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { createReadToolDefinition } from '@earendil-works/pi-coding-agent';

// Linux O_PATH is not exposed by Node. It lets us inspect an inode without
// opening a FIFO or invoking a device driver, even if the entry was just swapped.
const O_PATH = 0o10000000;
const DIRECTORY = O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const PI_PATH = '/';
const fdPath = fd => `/proc/self/fd/${fd}`;
const fdInfo = fd => `/proc/self/fdinfo/${fd}`;
const denied = () => new Error('Cannot read: expected a staged regular file in the workspace');

function pathParts(path) {
  if (typeof path !== 'string' || !path || path.includes('\0') || Buffer.byteLength(path) >= 4096) {
    throw denied();
  }
  const parts = path.split('/');
  if (parts.includes('..')) throw denied(); // Check before any normalization, including for absolute paths.
  return parts.filter(part => part !== '' && part !== '.');
}

function openWorkspace(parts) {
  let fd = openSync('/', DIRECTORY);
  try {
    for (const part of parts) {
      const parent = fd;
      fd = openSync(`${fdPath(parent)}/${part}`, DIRECTORY);
      closeSync(parent);
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function mountId(info) {
  const id = /^mnt_id:[ \t]+(\d+)$/m.exec(info)?.[1];
  if (!id) throw denied();
  return id;
}

function workspaceIdentity(fd) {
  const { dev, ino } = fstatSync(fd, { bigint: true });
  return { dev, ino, mount: mountId(readFileSync(fdInfo(fd), 'utf8')) };
}

export function makeWorkspaceRead(workspace) {
  if (process.platform !== 'linux') throw new Error('Workspace reads require Linux with procfs');
  const workspaceParts = pathParts(workspace);
  if (!workspace.startsWith('/') || !workspaceParts.length) throw denied();

  // The coordinator supplies the staging directory and keeps it and its
  // ancestors under trusted write control. Recheck its identity on each read.
  let identity;
  try {
    const fd = openWorkspace(workspaceParts);
    try { identity = workspaceIdentity(fd); } finally { closeSync(fd); }
  } catch {
    throw new Error('Cannot initialize the workspace read boundary');
  }

  async function* stagedChunks(parts, signal) {
    let root, directory, leaf, file;
    try {
      signal?.throwIfAborted();
      root = openWorkspace(workspaceParts);
      const current = workspaceIdentity(root);
      if (current.dev !== identity.dev || current.ino !== identity.ino || current.mount !== identity.mount) {
        throw denied();
      }

      for (const part of parts.slice(0, -1)) {
        signal?.throwIfAborted();
        const parent = directory;
        directory = await open(`${fdPath(parent?.fd ?? root)}/${part}`, DIRECTORY);
        await parent?.close();
        // Unlike st_dev, mount IDs detect bind mounts on the same filesystem.
        if (mountId(await readFile(fdInfo(directory.fd), 'utf8')) !== identity.mount) throw denied();
      }

      leaf = await open(`${fdPath(directory?.fd ?? root)}/${parts.at(-1)}`, O_PATH | constants.O_NOFOLLOW);
      const staged = await leaf.stat({ bigint: true });
      if (!staged.isFile() || staged.nlink !== 1n ||
          mountId(await readFile(fdInfo(leaf.fd), 'utf8')) !== identity.mount) throw denied();

      // Follow only the kernel's link for our pinned descriptor, not a user path.
      signal?.throwIfAborted();
      file = await open(fdPath(leaf.fd), constants.O_RDONLY | constants.O_NONBLOCK);
      const opened = await file.stat({ bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== staged.dev || opened.ino !== staged.ino) {
        throw denied();
      }
      const chunk = Buffer.allocUnsafe(64 * 1024);
      for (let remaining = opened.size; remaining > 0n;) {
        signal?.throwIfAborted();
        const length = remaining < BigInt(chunk.length) ? Number(remaining) : chunk.length;
        const { bytesRead } = await file.read(chunk, 0, length, null);
        if (!bytesRead) break;
        remaining -= BigInt(bytesRead);
        yield chunk.subarray(0, bytesRead);
      }
    } catch {
      // Avoid exposing absolute host paths or internal descriptor names in errors.
      throw denied();
    } finally {
      try { await Promise.all([file?.close(), leaf?.close(), directory?.close()]); }
      finally { if (root !== undefined) closeSync(root); }
    }
  }

  function piRead(parts) {
    return createReadToolDefinition(PI_PATH, {
      operations: {
        async access(path) {
          if (!parts || path !== PI_PATH) throw denied();
          // stagedChunks checks readability by opening the validated inode.
        },
        async readFile() { throw denied(); }, // No unbounded buffer or image fallback.
        createReadStream: (_path, { signal }) => stagedChunks(parts, signal),
      },
    });
  }

  return {
    ...piRead(),
    name: 'jarvis_read',
    label: 'jarvis_read',
    renderCall: undefined, // The stock renderer links paths relative to the session cwd.
    description: 'Preview a staged text file in the workspace. Use offset (1-based) and limit to page through long files.',
    promptSnippet: 'Read staged text files in the workspace',
    promptGuidelines: ['Use jarvis_read with a workspace-relative path to inspect staged text files.'],
    async execute(toolCallId, { path, offset, limit }, signal, onUpdate) {
      let parts = pathParts(path);
      if (path.endsWith('/') || path.split('/').at(-1) === '.') throw denied();
      if (path.startsWith('/')) {
        if (!workspaceParts.every((part, i) => part === parts[i])) throw denied();
        parts = parts.slice(workspaceParts.length);
      }
      if (!parts.length) throw denied();
      if ((offset !== undefined && (!Number.isSafeInteger(offset) || offset < 1)) ||
          (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0))) {
        throw new Error('Expected a positive integer offset and a non-negative integer limit');
      }

      // Pi probes its resolved path before calling our operations. Give it a
      // fixed path, never the model's input or the session's ambient cwd.
      const result = await piRead(parts).execute(toolCallId, { path: PI_PATH, offset, limit }, signal, onUpdate);
      if (!result.details?.truncation?.firstLineExceedsLimit) return result;
      // Pi normally suggests a host shell command for this case; this tool must not.
      const line = offset ?? 1;
      const text = `[Line ${line} exceeds the preview size limit. Use offset=${line + 1} to continue.]`;
      return { ...result, content: [{ type: 'text', text }], structuredContent: text };
    },
  };
}
