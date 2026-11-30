import { makeDiagnosticBash, probeSandbox } from './diagnostic-bash.mjs';
import { guardTool } from './turn-tools.mjs';
import { makeWorkspaceRead } from './workspace-read.mjs';

export async function selectNativeTools({ enabled, workspace, record, probe = probeSandbox, warn = console.warn }) {
  if (!enabled) return [];
  try {
    await probe();
    return [makeDiagnosticBash(), makeWorkspaceRead(workspace)].map(tool => guardTool(tool, record));
  } catch {
    warn('Native tool preflight failed; continuing with tool-free chat.');
    return [];
  }
}
