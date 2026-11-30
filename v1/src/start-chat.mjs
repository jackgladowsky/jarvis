import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Bot } from 'grammy';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { openRunSession } from './pi-session.mjs';
import { attachOwnerChat } from './telegram-chat.mjs';
import { selectNativeTools } from './native-tools.mjs';
import { appendShellTrace } from './shell-trace.mjs';

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const owner = Number(process.env.JARVIS_OWNER_ID);
  const provider = process.env.JARVIS_PROVIDER || 'openai';
  const modelId = process.env.JARVIS_MODEL;
  if (!token || !Number.isSafeInteger(owner) || owner < 1 || !modelId) {
    console.error('Set TELEGRAM_BOT_TOKEN, JARVIS_OWNER_ID and JARVIS_MODEL (see v1/README.md).');
    return 1;
  }
  process.umask(0o077);
  const dir = join(homedir(), '.jarvis-v1');
  const agentDir = join(dir, 'pi');
  const cwd = join(dir, 'workspace');
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  await mkdir(cwd, { recursive: true, mode: 0o700 });
  const modelRuntime = await ModelRuntime.create({ authPath: process.env.JARVIS_PI_AUTH_PATH || join(agentDir, 'auth.json'), modelsPath: null,
    modelsStorePath: join(agentDir, 'catalog.json'), refreshOnCreate: false, allowModelNetwork: false });
  const model = modelRuntime.getModel(provider, modelId);
  if (!model) { console.error('Unknown model. Check the exact provider and model ID with Pi.'); return 1; }
  if (!(await modelRuntime.listCredentials()).some(c => c.providerId === provider && c.type === 'oauth')) {
    console.error('No OAuth login for this provider in the configured Pi credential store. See v1/README.md.'); return 1;
  }
  const record = event => appendShellTrace(join(dir, 'traces'), { at: new Date().toISOString(), ...event });
  const tools = await selectNativeTools({ enabled: process.env.JARVIS_NATIVE_TOOLS === '1', workspace: cwd, record });
  if (tools.length) {
    // Pi's 0600 long-output artifacts stay inside the readable workspace, not global /tmp.
    process.env.TMPDIR = cwd;
    console.log('Native diagnostic Bash and workspace read selected for owner turns.');
  }
  const session = await openRunSession({ cwd, agentDir, modelRuntime, model, tools, thinkingLevel: process.env.JARVIS_THINKING_LEVEL });
  console.log(`Chat model: ${session.model.provider}/${session.model.id}, thinking=${session.thinkingLevel}`);
  const bot = new Bot(token);
  attachOwnerChat(bot, owner, session, { record });
  bot.catch(() => console.error('Telegram update failed; message and credentials omitted.'));
  const stop = () => { if (bot.isRunning()) void bot.stop().catch(() => {}); void session.abort().catch(() => {}); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    await bot.start({ allowed_updates: ['message'], onStart: () => console.log('JARVIS v1 is polling for owner DMs.') });
  } finally {
    session.dispose(); await modelRuntime.settleCredentialWrites();
    process.off('SIGINT', stop); process.off('SIGTERM', stop);
  }
  return 0;
}

try { process.exitCode = await main(); }
catch { console.error('Chat startup or polling failed. Check network, bot token, and competing pollers.'); process.exitCode = 1; }
