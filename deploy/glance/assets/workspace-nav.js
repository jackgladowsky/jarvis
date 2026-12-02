// Append to Glance's existing desktop and mobile menus. The home card is
// still an ordinary link if this enhancement is unavailable after an upgrade.
const chat = document.querySelector('meta[name="jarvis-chat-url"]')?.content;
if (chat?.startsWith('https://')) {
    for (const menu of document.querySelectorAll('.desktop-navigation, .mobile-navigation-page-links')) {
        const item = document.createElement('a');
        item.className = 'nav-item';
        item.href = chat;
        const text = document.createElement('span');
        text.className = 'nav-item-text';
        text.textContent = 'Chat';
        item.append(text);
        if (menu.firstElementChild) menu.firstElementChild.after(item);
        else menu.append(item);
    }
}
