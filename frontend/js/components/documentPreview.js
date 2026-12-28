import { loadMarked } from '../lib/featureLibraries.js';
import { renderMarkdownPreview } from '../utils/markdownDocuments.js';
import { replaceChildrenFromRenderedMarkup } from '../utils/dom.js';

const previews = new WeakMap();
let loadFailed = false;

// Only update the preview pane. Loading the parser must not replace the editor,
// interrupt typing or overwrite a newer draft in a reused preview node.
export function mountDocumentPreview(view, { documents, connections }) {
    const host = view.querySelector('[data-document-preview]');
    if (!host) return;
    const source = documents.draftContent;
    const databaseId = connections.active.id;
    const previous = previews.get(host);
    if (previous?.source === source && previous.databaseId === databaseId) return;

    const draft = { source, databaseId };
    previews.set(host, draft);

    function render() {
        if (!host.isConnected || previews.get(host) !== draft) return;
        host.removeAttribute('aria-busy');
        const fallback = loadFailed && source.trim();
        const notice = fallback ? `
            <div role="status" data-preview-load-error>
                Basic preview only. Markdown could not be loaded.
                <button class="standard-button" type="button" data-retry-markdown>Retry</button>
            </div>` : '';
        replaceChildrenFromRenderedMarkup(host, notice + renderMarkdownPreview(source, databaseId));
        host.querySelector('[data-retry-markdown]')?.addEventListener('click', load, { once: true });
    }

    async function load() {
        loadFailed = false;
        host.setAttribute('aria-busy', 'true');
        host.textContent = 'Loading preview…';
        try {
            await loadMarked();
        } catch {
            // Keep the built-in plain preview usable without retrying on each keystroke.
            loadFailed = true;
        }
        render();
    }

    if (!source.trim() || globalThis.marked?.parse || loadFailed) render();
    else void load();
}
