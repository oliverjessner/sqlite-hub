// Plain details elements (for example Scan settings) are sections, not menus.
const openMenu = 'details[open]:is([data-dropdown-button], [data-copy-column-menu], [data-data-sheet-column-menu], .sidebar-db-picker)';

export function closeMenusOutside(target = null) {
    for (const menu of document.querySelectorAll(openMenu)) {
        if (!menu.contains(target)) menu.open = false;
    }
}

export function dismissMenuOnEscape(root, target) {
    const focused = target?.closest?.(openMenu);
    const menu = focused && root.contains(focused) ? focused :
        Array.from(root.querySelectorAll(openMenu)).find(item => !item.closest('[inert]') && item.getClientRects().length);
    if (!menu) return false;
    menu.open = false;
    menu.querySelector(':scope > summary')?.focus({ preventScroll: true });
    return true;
}
