import type { FormEvent, Ref } from 'react';
import { Icon } from './conversation';

export function Composer({ draft, busy, onChange, onSubmit, inputRef }: {
  draft: string; busy: boolean; onChange: (value: string) => void; onSubmit: (event: FormEvent) => void;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  return <><form className="composer" onSubmit={onSubmit}>
    <textarea ref={inputRef} aria-label="Message Jarvis" placeholder="Message Jarvis…" rows={1} maxLength={4000}
      value={draft} onChange={e => onChange(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !matchMedia('(pointer: coarse)').matches) {
          e.preventDefault(); e.currentTarget.form?.requestSubmit();
        }
      }} />
    <button className="send" type="submit" aria-label="Send message" title="Send message" disabled={busy || !draft.trim()}><Icon name="send" /></button>
  </form>{draft.length >= 3500 && <small className="char-count">{draft.length} / 4000</small>}</>;
}
