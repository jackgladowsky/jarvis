import { currentOwnerId, currentOwnerTurn } from '../owner-turn.mjs';
import { installMarkdown } from './catalog.mjs';

// Only called with the primary transport's current owner message, never via a
// model tool, reply target, historic message, fetched document or generated text.
export function createSkillPaste({ dir, ownerId, record }) {
  return async text => {
    if (!/^\/save_skill(?:\r?\n|$)/.test(text)) return;
    const turn = currentOwnerTurn();
    if (!turn || currentOwnerId() !== ownerId) throw new Error('Saving a skill requires a verified owner turn');
    await record({ ...turn, type: 'skill.install.start' });
    let name, result;
    try {
      if (currentOwnerTurn() !== turn) throw new Error('Expired turn');
      name = await installMarkdown(dir, text.replace(/^\/save_skill(?:\r?\n)?/, ''));
      result = `Saved ${name}. You can use it by name or find it by meaning.`;
    } catch (e) {
      result = e.code === 'EEXIST' ? 'That skill folder already exists. I did not replace it.' :
        'Could not save the skill. Paste a complete SKILL.md after /save_skill on its own line, with a valid name, description and body.';
    }
    await record({ ...turn, type: 'skill.install.outcome', status: name ? 'ok' : 'error', name }).catch(() => {});
    return result;
  };
}
