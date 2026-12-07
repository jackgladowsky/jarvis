import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { modelFiles, modelRevision, verifyModelFile } from '../src/memory/minilm.mjs';

// Explicit installation only. Download immutable public artifacts, never send chat data.
process.umask(0o077);
const dir = join(homedir(), '.jarvis', 'models', 'minilm');
await mkdir(dir, { recursive: true, mode: 0o700 });
for (const name of Object.keys(modelFiles)) {
  const path = join(dir, name);
  try { verifyModelFile(name, await readFile(path)); continue; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const file = name.endsWith('.onnx') ? `onnx/${name}` : name;
  const url = `https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/${modelRevision}/${file}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Model download failed: HTTP ${res.status}`);
  const bytes = verifyModelFile(name, Buffer.from(await res.arrayBuffer()));
  const tmp = join(dir, `${name}.${randomUUID()}.tmp`);
  await writeFile(tmp, bytes, { mode: 0o600, flag: 'wx' }); await rename(tmp, path);
}
console.log('Verified local MiniLM model and tokenizer.');
