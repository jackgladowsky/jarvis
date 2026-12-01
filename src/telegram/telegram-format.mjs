import { marked } from 'marked';

const MAX = 4096;
const mark = type => ({ type });
function safeUrl(value) {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined; }
  catch { return undefined; }
}

// Render text and Telegram entities, not HTML/MarkdownV2. Model text cannot close tags,
// and punctuation in a command needs no Telegram escaping. Offsets are UTF-16 units.
function renderTokens(tokens) {
  let text = ''; const entities = [], open = [];
  function emit(value, styles = []) {
    if (!value) return;
    let i = 0;
    while (i < open.length && i < styles.length && open[i].style === styles[i]) i++;
    while (open.length > i) {
      const { style, offset } = open.pop();
      entities.push({ ...style, offset, length: text.length - offset });
    }
    for (; i < styles.length; i++) open.push({ style: styles[i], offset: text.length });
    text += value;
  }
  function walk(list, styles = [], depth = 0) {
    for (const t of list) {
      const styled = type => styles.some(s => s.type === type) ? styles : [...styles, mark(type)];
      switch (t.type) {
        case 'space': emit(t.raw, styles); break;
        case 'br': emit('\n', styles); break;
        case 'hr': emit('────', styles); break;
        case 'heading': case 'strong': walk(t.tokens, styled('bold'), depth); break;
        case 'em': walk(t.tokens, styled('italic'), depth); break;
        case 'del': walk(t.tokens, styled('strikethrough'), depth); break;
        case 'paragraph': walk(t.tokens, styles, depth); break;
        case 'blockquote': walk(t.tokens, styled('blockquote'), depth); break;
        case 'code': emit(t.text || ' ', [{ type: 'pre', ...(/^[\w.+-]{1,32}$/.test(t.lang ?? '') ? { language: t.lang } : {}) }]); break;
        case 'codespan': emit(t.text, [mark('code')]); break;
        case 'image': case 'link': {
          const url = safeUrl(t.href);
          const next = url ? [...styles.filter(s => s.type !== 'blockquote'), { type: 'text_link', url }] : styles;
          if (t.tokens?.length) walk(t.tokens, next, depth); else emit(t.text || url || '', next);
          break;
        }
        case 'list': {
          if (depth) emit('\n', styles);
          t.items.forEach((item, i) => {
            if (i) emit('\n', styles);
            emit('  '.repeat(depth) + (t.ordered ? `${Number(t.start) + i}. ` : '• '), styles);
            walk(item.tokens, styles, depth + 1);
          });
          break;
        }
        case 'checkbox': emit(t.checked ? '☑ ' : '☐ ', styles); break;
        case 'table': {
          // Telegram has no table entity. Keep cell formatting, including source links.
          [t.header, ...t.rows].forEach((row, i) => {
            if (i) emit('\n', styles);
            row.forEach((cell, j) => { if (j) emit('  |  ', styles); walk(cell.tokens, i ? styles : styled('bold'), depth); });
          }); break;
        }
        default:
          if (t.tokens) walk(t.tokens, styles, depth); else emit(t.text ?? t.raw ?? '', styles);
      }
      // Some block tokens consume the newline separating them from the next block.
      if (['heading','code','list','table','hr','blockquote','paragraph'].includes(t.type) && t.raw.endsWith('\n') && !text.endsWith('\n')) emit('\n');
    }
  }
  walk(tokens);
  while (open.length) { const { style, offset } = open.pop(); entities.push({ ...style, offset, length: text.length - offset }); }
  return { text, entities: entities.sort((a,b) => a.offset-b.offset || b.length-a.length) };
}

export function renderTelegram(markdown) {
  let rendered;
  try { rendered = renderTokens(marked.lexer(markdown)); } catch { /* Unusual Markdown should still be deliverable. */ }
  const { text, entities } = rendered?.text.trim() ? rendered : { text: markdown, entities: [] };
  const chunks = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + MAX, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end - 1);
      if (newline > start + MAX / 2) end = newline + 1;
      else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    const part = text.slice(start, end);
    const spans = [];
    for (const e of entities) {
      if (e.offset >= end) break;
      const lo = Math.max(start, e.offset), hi = Math.min(end, e.offset + e.length);
      if (hi > lo && spans.length < 100) spans.push({ ...e, offset: lo - start, length: hi - lo });
    }
    if (part.trim()) chunks.push({ text: part, entities: spans });
    start = end;
  }
  return chunks;
}
