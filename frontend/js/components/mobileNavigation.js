const toggleSelector = '[data-action="toggle-mobile-navigation"]';

export function setupMobileNavigation({ shell, topNav, sidebar, panel }) {
    const page = shell.ownerDocument;
    const desktop = page.defaultView.matchMedia('(min-width: 768px)');
    const main = shell.querySelector('.app-main');
    const isOpen = () => shell.classList.contains('mobile-navigation-open');

    function setExpanded(expanded) {
        // The header and sidebar contents are rendered after the shell is mounted.
        const toggle = topNav.querySelector(toggleSelector);
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.querySelector('span').textContent = expanded ? 'close' : 'menu';
        shell.classList.toggle('mobile-navigation-open', expanded);
        // The view inside main can independently be inert while a document is saving.
        main.inert = expanded;
        panel.inert = expanded;

        if (expanded) sidebar.querySelector('.sidebar-links a')?.focus();
        else if (!desktop.matches) toggle.focus({ preventScroll: true });
    }

    function closePicker(restoreFocus = false) {
        const picker = sidebar.querySelector('.sidebar-db-picker[open]');
        if (!picker) return false;
        const focusSummary = restoreFocus || (desktop.matches && picker.contains(page.activeElement));
        picker.open = false;
        if (focusSummary) picker.querySelector('summary').focus();
        return true;
    }

    function close() {
        if (!isOpen()) return;
        closePicker();
        setExpanded(false);
    }

    function handleEscape() {
        if (!isOpen()) return false;
        if (!closePicker(true)) setExpanded(false);
        return true;
    }

    page.addEventListener('click', ({ target }) => {
        if (desktop.matches || !target.closest) return;
        if (target.closest(toggleSelector)) {
            if (isOpen()) close();
            else setExpanded(true);
            return;
        }
        if (isOpen() && (!sidebar.contains(target) || target.closest('a[href], [data-action="select-connection"]'))) {
            close();
        }
    });

    page.defaultView.addEventListener('hashchange', close);
    desktop.addEventListener('change', () => {
        if (desktop.matches) close();
        else closePicker();
    });
    return { close, isOpen, handleEscape };
}
