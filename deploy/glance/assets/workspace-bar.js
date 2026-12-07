// Trusted static code: Glance serves this file locally; chat bundles it at build time.
export function workspaceBar({ dashboard, chat, current, mark }) {
    const nav = document.createElement('nav');
    nav.className = 'workspace-nav';
    nav.setAttribute('aria-label', 'Workspace');
    const brand = document.createElement('span');
    brand.className = 'workspace-brand';
    const logo = document.createElement('img');
    logo.alt = ''; logo.src = mark; logo.width = logo.height = 22;
    const wordmark = document.createElement('span');
    wordmark.textContent = 'JARVIS';
    brand.append(logo, wordmark);
    nav.append(brand);
    for (const [label, path] of [['Dashboard', '/'], ['Chat', null], ['Planner', '/planner'], ['Operations', '/operations']]) {
        if (path && !dashboard) continue;
        const link = document.createElement('a');
        link.href = path ? new URL(path, dashboard).href : chat;
        link.textContent = label;
        if (label === current) link.setAttribute('aria-current', 'page');
        nav.append(link);
    }
    return nav;
}
