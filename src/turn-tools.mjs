import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { workerTurn } from './tasks/worker-scope.mjs';
import { currentOwnerTurn } from './owner-turn.mjs';
import { currentModelAttempt } from './trace/model-trace.mjs';

// A Gmail result (or a denial) must not turn into a shell command, file read,
// or public search. Separate those capabilities even within a parallel batch.
const turnChannels = new WeakMap();
function claimChannel(turn, channel) {
  // Fixed health reads and working-note edits can accompany recall or ordinary
  // work. Record the stronger channel, so neither can bridge memory to shell.
  const prior = turnChannels.get(turn);
  if (channel === 'local-context' && (prior === 'other' || prior === 'memory')) return;
  if (prior === 'local-context' && (channel === 'other' || channel === 'memory')) { turnChannels.set(turn, channel); return; }
  if (prior && prior !== channel) {
    if (channel === 'memory' || turnChannels.get(turn) === 'memory') throw new Error('Private memory and other tools cannot be mixed in the same owner turn');
    if (channel === 'calendar' || turnChannels.get(turn) === 'calendar') throw new Error('Private Calendar and other tools cannot be mixed in the same owner turn');
    throw new Error('Gmail and other tools cannot be mixed in the same owner turn');
  }
  turnChannels.set(turn, channel);
}

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const spillFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const spillName = /^pi-bash-[0-9a-f]{16}\.log$/;
const unavailable = reason => ({ status: 'unavailable', reason });

function isPrivateFile(stat, uid) {
  const mode = stat.mode & 0o7777n;
  return stat.isFile() && stat.uid === BigInt(uid) && stat.nlink === 1n && (mode === 0o600n || mode === 0o400n);
}

async function archiveBashSpill(directory, fullOutputPath) {
  if (typeof fullOutputPath !== 'string' || fullOutputPath.length === 0) return unavailable('missing_path');
  const name = basename(fullOutputPath);
  if (!spillName.test(name) || fullOutputPath !== join(directory, name)) return unavailable('invalid_path');
  // Use fd-relative lookups on Linux. If they are unavailable, do not fall back
  // to reopening a checked pathname (which can be swapped before the read).
  if (process.platform !== 'linux' || !process.geteuid) return unavailable('unsupported_host');
  const uid = process.geteuid();
  let parent;
  let file;
  try {
    parent = await open('/', directoryFlags);
    for (const part of directory.split('/').filter(Boolean)) {
      const previous = parent;
      parent = await open(`/proc/self/fd/${previous.fd}/${part}`, directoryFlags);
      await previous.close();
    }
    const directoryStat = await parent.stat();
    if (directoryStat.uid !== uid || (directoryStat.mode & 0o077) !== 0) return unavailable('unsafe_directory');

    const entry = `/proc/self/fd/${parent.fd}/${name}`;
    const listed = await lstat(entry, { bigint: true });
    if (!isPrivateFile(listed, uid)) return unavailable('unsafe_file');
    file = await open(entry, spillFlags);
    const before = await file.stat({ bigint: true });
    if (!isPrivateFile(before, uid) || before.dev !== listed.dev || before.ino !== listed.ino) return unavailable('unsafe_file');
    const bytes = await file.readFile();
    const after = await file.stat({ bigint: true });
    if (BigInt(bytes.length) !== before.size || before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) return unavailable('file_changed');
    const text = bytes.toString('utf8');
    const isUtf8 = bytes.equals(Buffer.from(text, 'utf8'));
    return { status: 'captured', encoding: isUtf8 ? 'utf8' : 'base64', byteLength: bytes.length,
      content: isUtf8 ? text : bytes.toString('base64') };
  } catch (error) {
    return unavailable(error.code === 'ENOENT' ? 'missing_file' : 'unsafe_or_unreadable');
  } finally {
    await file?.close().catch(() => {});
    await parent?.close().catch(() => {});
  }
}

function snapshotResult(result) {
  // Pi tool content is text/image. Do not capture assistant messages, provider
  // reasoning, or arbitrary SDK state outside the tool-result fields.
  const fields = {};
  for (const key of ['content', 'structuredContent', 'details', 'truncation', 'isError']) {
    if (result != null && Object.hasOwn(result, key)) fields[key] = result[key];
  }
  if (Array.isArray(fields.content)) fields.content = fields.content.filter(part => part?.type === 'text' || part?.type === 'image');
  return structuredClone(fields);
}

async function recordOutcome(record, event) {
  try { await record(await event()); }
  catch { /* Execution already happened; never turn a trace failure into a tool failure. */ }
}

// artifactDir is trusted host configuration, never a tool argument. By default,
// use Pi's OS temp directory at invocation time, but only if it passes the same
// private-directory check. The recorder decides how the evidence is persisted.
export function guardTool(definition, record, { artifactDir, capability = 'other' } = {}) {
  const configuredDir = artifactDir === undefined ? undefined : resolve(artifactDir);
  return {
    ...definition,
    // Set by the local implementation, never by an MCP advertisement or tool name.
    jarvisCapability: capability,
    async execute(toolCallId, params, ...rest) {
      const authority = () => currentOwnerTurn() ?? workerTurn(definition.name, capability);
      const turn = authority();
      if (!turn) throw new Error('Tool execution requires an active owner turn');

      const ids = { ...turn, ...currentModelAttempt(toolCallId), toolCallId, toolName: definition.name, role: 'tool' };
      const isBash = ids.toolName === 'bash' || ids.toolName === 'jarvis_bash';
      // Require recorded intent before invoking a tool that may have side effects.
      await record({ type: 'tool.start', ...ids, arguments: structuredClone(params) });

      let result;
      let directory;
      try {
        // A detached call can lose authority while waiting for the recorder.
        if (authority() !== turn) throw new Error('Owner turn expired before tool execution');
        const localContext = capability === 'notes' || (capability === 'server-health' && definition.name === 'jarvis_server_health');
        claimChannel(turn, localContext ? 'local-context' : ['gmail','calendar','memory'].includes(capability) ? capability : 'other');
        if (isBash) directory = configuredDir ?? resolve(tmpdir());
        result = await definition.execute(toolCallId, params, ...rest);
      } catch (error) {
        await recordOutcome(record, () => ({
          type: 'tool.outcome', ...ids, status: 'error',
          error: error instanceof Error ? error.message : String(error),
          ...(error instanceof Error ? { errorName: error.name } : {}),
        }));
        throw error;
      }

      await recordOutcome(record, async () => {
        const payload = snapshotResult(result);
        const toolTruncated = payload.details?.truncation?.truncated === true ||
          payload.structuredContent?.truncated === true || payload.truncation?.truncated === true || payload.truncation === true;
        const exitCode = payload.structuredContent?.exit_code;
        return {
          type: 'tool.outcome', ...ids, status: payload.isError === true ? 'error' : 'ok',
          ...(Number.isInteger(exitCode) ? { exitCode } : {}),
          result: payload, toolTruncated,
          ...(isBash && toolTruncated ? { outputEvidence: await archiveBashSpill(directory, payload.details?.fullOutputPath) } : {}),
        };
      });
      return result;
    },
  };
}
