import { workspaceBar } from './workspace-bar.js';

const chat = document.querySelector('meta[name="jarvis-chat-url"]')?.content;
const container = document.querySelector('.body-content');
const nativeLinks = [...document.querySelectorAll('.desktop-navigation a')];
if (container && chat?.startsWith('https://')) {
    const header = document.createElement('header');
    header.className = 'workspace-mast';
    const current = nativeLinks.find(link => link.hasAttribute('aria-current'))?.textContent.trim();
    const bar = workspaceBar({ dashboard: location.origin, chat, current, mark: '/assets/mark.svg' });
    header.append(bar);
    container.prepend(header);
    // Keep any operator-added Glance pages reachable, without changing the main bar.
    const main = new Set([...bar.querySelectorAll('a')].map(link => link.textContent));
    const more = nativeLinks.filter(link => !main.has(link.textContent.trim()));
    if (more.length) {
        const pages = document.createElement('nav');
        pages.className = 'extra-pages'; pages.setAttribute('aria-label', 'More dashboard pages');
        pages.append(...more.map(link => link.cloneNode(true)));
        header.after(pages);
    }
    container.classList.add('with-workspace-bar');
}
