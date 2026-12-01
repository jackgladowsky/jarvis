import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const modelRevision = '751bff37182d3f1213fa05d7196b954e230abad9';
export const modelFiles = {
  'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
  'model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
};
export const vectorVersion = `MiniLM:${modelRevision}:first256-mean-l2-v1`;
export function verifyModelFile(name, bytes) {
  if (createHash('sha256').update(bytes).digest('hex') !== modelFiles[name]) throw new Error(`Unexpected MiniLM file: ${name}`);
  return bytes;
}

// No hub client, network fallback, or downloaded code in the inference path.
export async function loadMiniLM(dir) {
  const [{ Tokenizer }, ort] = await Promise.all([import('@huggingface/tokenizers'), import('onnxruntime-node')]);
  const load = async name => verifyModelFile(name, await readFile(join(dir, name)));
  const tokenizer = new Tokenizer(JSON.parse(await load('tokenizer.json')), {});
  const session = await ort.InferenceSession.create(await load('model_quantized.onnx'), {
    executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1,
  });
  return {
    async embed(text) {
      const { ids } = tokenizer.encode(text);
      // Unpadded single exchange. Preserve BERT's final SEP token on truncation.
      const tokens = ids.length > 256 ? [...ids.slice(0, 255), ids.at(-1)] : ids;
      const tensor = values => new ort.Tensor('int64', BigInt64Array.from(values, BigInt), [1, tokens.length]);
      const { last_hidden_state: hidden } = await session.run({ input_ids: tensor(tokens),
        attention_mask: tensor(tokens.map(() => 1)), token_type_ids: tensor(tokens.map(() => 0)) });
      const v = new Float32Array(384);
      if (hidden.data.length !== tokens.length * v.length) throw new Error('Unexpected MiniLM output');
      for (let i = 0; i < hidden.data.length; i++) v[i % 384] += hidden.data[i];
      // Mean then L2 normalization equals L2 normalization of the sum.
      const norm = Math.hypot(...v);
      if (!Number.isFinite(norm) || !norm) throw new Error('Invalid MiniLM embedding');
      return v.map(x => x / norm);
    },
    close: () => session.release(),
  };
}
