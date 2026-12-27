export function findControl(root, previous) {
    if (!previous) return null;
    if (root.contains(previous)) return previous;
    // A render can replace a control and its containing view or dialog.
    // Require a unique match, including row, column and action identifiers.
    const keys = previous.getAttributeNames().filter(key =>
        key.startsWith('data-') || ['id', 'name', 'form', 'aria-label', 'href'].includes(key));
    if (!keys.length) return null;
    const selector = previous.localName + keys.map(key =>
        `[${CSS.escape(key)}="${CSS.escape(previous.getAttribute(key))}"]`).join('');
    const matches = root.querySelectorAll(selector);
    return matches.length === 1 ? matches[0] : null;
}

function createRenderedMarkupFragment(contextNode, markup) {
    const range = document.createRange();

    range.selectNodeContents(contextNode);
    return range.createContextualFragment(String(markup ?? ''));
}

// Renderers must escape user-controlled values before markup reaches this DOM boundary.
export function replaceChildrenFromRenderedMarkup(target, markup) {
    if (!(target instanceof Element)) {
        return false;
    }

    target.replaceChildren(createRenderedMarkupFragment(target, markup));
    return true;
}

export function replaceElementFromRenderedMarkup(target, markup) {
    if (!(target instanceof Element)) {
        return false;
    }

    const range = document.createRange();

    range.selectNode(target);
    target.replaceWith(range.createContextualFragment(String(markup ?? '')));
    return true;
}
