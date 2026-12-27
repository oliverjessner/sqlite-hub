// Only inspect the layer about to be unmounted. A dialog can sit over an
// unsaved Row Editor, and closing that dialog must leave the row intact.
export function protectDraftOnEscape(layer) {
    if (!layer) return false;
    const pending = layer.querySelector('[data-escape-warning]');
    if (pending) {
        pending.remove();
        return false;
    }

    const changed = Array.from(layer.querySelectorAll('textarea:not([readonly])'))
        .find(field => field.value !== field.defaultValue);
    if (!changed) return false;

    // Keep the original form mounted, including edits temporarily hidden by Set NULL.
    const warning = document.createElement('p');
    warning.dataset.escapeWarning = '';
    warning.className = 'shrink-0 border-b border-primary-container/20 bg-surface-container-high px-4 py-3 text-sm text-primary-container';
    warning.setAttribute('role', 'alert');
    warning.textContent = 'Unsaved text. Press Escape again to discard your changes.';
    layer.prepend(warning);
    const field = changed.matches(':disabled')
        ? changed.closest('[data-row-editor-field]')?.querySelector('[data-row-editor-null-toggle]')
        : changed;
    field?.focus();

    const controller = new AbortController();
    const reset = () => {
        warning.remove();
        controller.abort();
    };
    for (const type of ['input', 'click']) {
        layer.addEventListener(type, reset, { signal: controller.signal });
    }
    layer.addEventListener('focusout', event => {
        if (!layer.contains(event.relatedTarget)) reset();
    }, { signal: controller.signal });
    layer.addEventListener('keydown', event => {
        if (event.key !== 'Escape') reset();
    }, { signal: controller.signal });
    return true;
}
