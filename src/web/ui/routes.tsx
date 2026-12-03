import type { AnchorHTMLAttributes } from 'react';

export type Page = 'dashboard' | 'chat';
// The same bundle also runs on the original /jarvis/ mount.
const clean = !location.pathname.startsWith('/jarvis');
export const currentPage = (): Page => (clean && location.pathname === '/chat') || location.hash === '#chat' ? 'chat' : 'dashboard';
const href = (page: Page) => clean ? (page === 'chat' ? '/chat' : '/') : `#${page}`;
if (clean && ['#chat', '#dashboard'].includes(location.hash)) history.replaceState(null, '', href(currentPage()));
export function navigate(page: Page) {
  const next = href(page);
  if (!clean) { location.hash = next; return; }
  if (location.pathname === next) return;
  history.pushState(null, '', next);
  window.dispatchEvent(new Event('workspace-navigation'));
}
export function PageLink({ to, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: Page }) {
  return <a {...props} href={href(to)} onClick={e => {
    if (clean && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) { e.preventDefault(); navigate(to); }
  }} />;
}
