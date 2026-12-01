import { memo } from 'react';
import { Highlight, Prism } from 'prism-react-renderer';

// Only registered grammars; never autodetect or fetch a grammar for user text.
export default memo(function CodeTokens({ language, text }: { language: string; text: string }) {
  if (!Object.hasOwn(Prism.languages, language) || typeof Prism.languages[language] !== 'object') return <>{text}</>;
  return <Highlight language={language} code={text}>{({ tokens }) => <>{tokens.map((line, i) => <span key={i}>
    {i > 0 && '\n'}{line.map((t, j) => !t.empty && <span key={j} className={`token ${t.types.join(' ')}`}>{t.content}</span>)}
  </span>)}</>}</Highlight>;
});
