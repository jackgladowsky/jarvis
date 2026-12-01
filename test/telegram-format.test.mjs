import assert from 'node:assert/strict';
import test from 'node:test';
import { renderTelegram } from '../src/telegram/telegram-format.mjs';

function render(markdown) {
  const messages = renderTelegram(markdown);
  assert.ok(Array.isArray(messages) && messages.length > 0);
  for (const { text, entities } of messages) {
    assert.equal(typeof text, 'string');
    assert.ok(text.length > 0);
    assert.ok(Array.isArray(entities));
    for (const { type, offset, length } of entities) {
      assert.ok(Number.isInteger(offset) && offset >= 0, `${type}: invalid offset`);
      assert.ok(Number.isInteger(length) && length > 0, `${type}: invalid length`);
      assert.ok(offset + length <= text.length, `${type}: entity exceeds message`);
    }
  }
  return messages;
}

function singleMessage(markdown) {
  const messages = render(markdown);
  assert.equal(messages.length, 1);
  return messages[0];
}

function assertEntity({ text, entities }, type, label, fields = {}) {
  const offset = text.indexOf(label);
  assert.notEqual(offset, -1, `Missing text: ${label}`);
  assert.ok(entities.some(entity =>
    entity.type === type && entity.offset === offset && entity.length === label.length &&
    Object.entries(fields).every(([key, value]) => entity[key] === value)
  ), `Expected ${type} over ${JSON.stringify(label)} at UTF-16 offset ${offset}`);
}

test('renders headings as bold and measures entity ranges in UTF-16', () => {
  const message = singleMessage('# 🚀 Launch\n\n🚀 **All systems go**');
  assertEntity(message, 'bold', '🚀 Launch');
  assertEntity(message, 'bold', 'All systems go');
});

test('renders inline italic after an emoji', () => {
  const message = singleMessage('✨ This is *important*, not urgent.');
  assert.equal(message.text, '✨ This is important, not urgent.');
  assertEntity(message, 'italic', 'important');
});

test('renders inline code and fenced preformatted code with its language', () => {
  const body = 'const ok = x < y;\nconsole.log(ok);';
  const message = singleMessage(`Compare \`x < y\`.\n\n\`\`\`js\n${body}\n\`\`\``);
  assertEntity(message, 'code', 'x < y');
  const pre = message.entities.find(entity => entity.type === 'pre');
  assert.ok(pre, 'Expected a pre entity');
  assert.equal(pre.language, 'js');
  assert.equal(pre.offset, message.text.indexOf(body));
  assert.equal(message.text.slice(pre.offset, pre.offset + pre.length).replace(/\n$/, ''), body);
});

test('renders HTTP and HTTPS links as text_link entities', () => {
  const message = singleMessage('[Docs](https://example.com/docs?q=telegram) and [Home](http://example.org/)');
  assert.equal(message.text, 'Docs and Home');
  assertEntity(message, 'text_link', 'Docs', { url: 'https://example.com/docs?q=telegram' });
  assertEntity(message, 'text_link', 'Home', { url: 'http://example.org/' });
});

test('keeps an unsafe link label visible without a clickable entity', () => {
  const { text, entities } = singleMessage('[Unsafe label](javascript:alert(1))');
  assert.ok(text.includes('Unsafe label'));
  assert.ok(!entities.some(({ type }) => type === 'text_link' || type === 'url'));
});

test('renders raw HTML as literal text rather than formatting', () => {
  const inline = singleMessage('Before <b>keep me</b> after.');
  assert.equal(inline.text, 'Before <b>keep me</b> after.');
  assert.deepEqual(inline.entities, []);

  const block = singleMessage('<div>Keep this too</div>');
  assert.equal(block.text.trimEnd(), '<div>Keep this too</div>');
  assert.deepEqual(block.entities, []);
});

test('preserves list item order and inline styles without requiring a marker layout', () => {
  const message = singleMessage('- **First item**\n- Second item\n\n1. *Third item*\n2. Fourth item');
  let previous = -1;
  for (const label of ['First item', 'Second item', 'Third item', 'Fourth item']) {
    const offset = message.text.indexOf(label);
    assert.ok(offset > previous, `Missing or out-of-order list item: ${label}`);
    previous = offset;
  }
  assertEntity(message, 'bold', 'First item');
  assertEntity(message, 'italic', 'Third item');
});

test('splits a reply over 4096 while preserving text and styles across chunks', () => {
  const prefix = 'Start: ';
  const bold = 'bold words '.repeat(420) + 'bold end';
  const italic = 'italic words '.repeat(350) + 'italic end';
  const expected = `${prefix}${bold} / ${italic} :End`;
  const messages = render(`${prefix}**${bold}** / *${italic}* :End`);

  assert.ok(messages.length > 1, 'Expected multiple messages');
  for (const { text } of messages) assert.ok(text.length <= 4096, 'Message exceeds 4096');
  assert.equal(messages.map(({ text }) => text).join(''), expected);

  // Translate chunk-local ranges back into full-reply coverage without assuming split points.
  for (const [type, start, length] of [
    ['bold', prefix.length, bold.length],
    ['italic', prefix.length + bold.length + ' / '.length, italic.length],
  ]) {
    const actual = new Uint8Array(expected.length);
    let base = 0;
    for (const { text, entities } of messages) {
      for (const entity of entities.filter(entity => entity.type === type)) {
        actual.fill(1, base + entity.offset, base + entity.offset + entity.length);
      }
      base += text.length;
    }
    const expectedCoverage = new Uint8Array(expected.length).fill(1, start, start + length);
    assert.deepEqual(actual, expectedCoverage, `${type} coverage changed after splitting`);
  }
});
