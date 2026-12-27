import { replaceChildrenFromRenderedMarkup } from '../utils/dom.js';

const controls = 'button, input, select, textarea, a[href], summary, [tabindex], [contenteditable="true"]';

function isTabStop(element) {
    return element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert], [hidden]') &&
        element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible';
}

// Let the browser handle Tab inside the dialog. Only intervene at the boundaries.
export function wrapModalTab(event, dialog) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const candidates = Array.from(dialog.querySelectorAll(controls));
    const first = candidates.find(isTabStop);
    const last = candidates.findLast(isTabStop);
    const boundary = event.shiftKey ? first : last;
    if (first && dialog.contains(event.target) && event.target !== dialog && event.target !== boundary) return;

    event.preventDefault();
    const next = event.shiftKey ? last : first;
    (next ?? dialog).focus();
}

function findControl(root, previous) {
    if (!previous) return null;
    if (root.contains(previous)) return previous;
    // A render can replace the opener or any control inside an updating dialog.
    // Require a unique match, including row, column and action identifiers.
    const keys = previous.getAttributeNames().filter(key =>
        key.startsWith('data-') || ['id', 'name', 'form', 'aria-label', 'href'].includes(key));
    if (!keys.length) return null;
    const selector = previous.localName + keys.map(key =>
        `[${CSS.escape(key)}="${CSS.escape(previous.getAttribute(key))}"]`).join('');
    const matches = root.querySelectorAll(selector);
    return matches.length === 1 ? matches[0] : null;
}

function firstTabStop(root, selector) {
    return Array.from(root.querySelectorAll(selector)).find(isTabStop);
}

function focusDialog(dialog, previous) {
    const body = dialog.querySelector('.app-modal-body');
    const preferred = firstTabStop(dialog, '[autofocus]');
    const replacement = findControl(dialog, previous);
    // Validation errors take precedence over the control used to submit the form.
    if (!preferred?.matches('[aria-invalid="true"]') && replacement && isTabStop(replacement)) {
        replacement.focus();
        if (typeof previous.selectionStart === 'number' && typeof replacement.selectionStart === 'number') {
            replacement.setSelectionRange(previous.selectionStart, previous.selectionEnd, previous.selectionDirection);
        }
        replacement.scrollTop = previous.scrollTop;
        replacement.scrollLeft = previous.scrollLeft;
        return;
    }

    const initial = preferred ??
        firstTabStop(body, 'input:not([readonly]), textarea:not([readonly]), select') ??
        firstTabStop(body, '[data-action="close-modal"]') ??
        firstTabStop(body, controls) ?? firstTabStop(dialog, controls) ?? dialog;
    initial.focus();
    if (typeof initial.selectionStart === 'number') {
        initial.setSelectionRange(initial.value.length, initial.value.length);
    }
}

export function createModalFocus({ shell, modal, toast, sidebar, topNav, view, panel, statusBar }) {
    let trigger = null;
    let routePath;
    let connectionId;

    function updateContext(state) {
        if (routePath !== state.route.path || connectionId !== state.connections.active?.id) {
            trigger = null;
            routePath = state.route.path;
            connectionId = state.connections.active?.id;
        }
    }

    function rememberTrigger(node) {
        if (!node || modal.firstElementChild || !shell.contains(node)) return;
        // A menu item disappears as soon as its action is chosen.
        const control = node.closest(controls);
        const element = control?.closest('details')?.querySelector('summary') ?? control;
        const root = element && [view, panel, sidebar, topNav, statusBar].find(region => region.contains(element));
        trigger = root ? { root, element } : null;
    }

    function returnFocus() {
        if (!trigger) return false;
        let target = findControl(trigger.root, trigger.element);
        trigger = null;
        if (target && sidebar.contains(target) && !isTabStop(target)) {
            target = topNav.querySelector('[data-action="toggle-mobile-navigation"]');
        }
        if (!target || !isTabStop(target)) return false;
        target.focus({ preventScroll: true });
        return true;
    }

    function render(markup) {
        const previous = modal.querySelector('[data-modal-kind]');
        const active = previous?.contains(document.activeElement) ? document.activeElement : null;
        const scrollTop = previous?.querySelector('.app-modal-body').scrollTop;
        shell.inert = Boolean(markup);
        toast.inert = Boolean(markup);
        replaceChildrenFromRenderedMarkup(modal, markup);
        if (!markup) return returnFocus();

        const dialog = modal.querySelector('[data-modal-kind]');
        const sameDialog = previous?.dataset.modalKind === dialog.dataset.modalKind;
        if (sameDialog) dialog.querySelector('.app-modal-body').scrollTop = scrollTop;
        focusDialog(dialog, sameDialog && active !== previous ? active : null);
        return true;
    }

    return { rememberTrigger, render, updateContext };
}
