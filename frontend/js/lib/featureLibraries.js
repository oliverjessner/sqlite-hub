// The bundled UMD scripts publish their APIs on the page. A second consumer
// can arrive during the same load, for example when a chart is resized.
function localLibrary(path, runtime) {
    let pending;
    return function load() {
        const ready = runtime();
        if (ready) return Promise.resolve(ready);
        if (pending) return pending;

        const script = document.createElement('script');
        script.src = path;
        pending = new Promise((resolve, reject) => {
            script.onload = () => {
                const library = runtime();
                if (library) resolve(library);
                else reject(new Error(`Missing library API after loading ${path}`));
            };
            script.onerror = () => reject(new Error(`Could not load ${path}`));
            document.head.append(script);
        }).finally(() => {
            // Keep the installed API, and allow a fresh attempt after failure.
            script.remove();
            pending = null;
        });
        return pending;
    };
}

export const loadECharts = localLibrary('/vendor/echarts/dist/echarts.min.js', () =>
    typeof globalThis.echarts?.init === 'function' && globalThis.echarts);

export const loadMarked = localLibrary('/vendor/marked/lib/marked.umd.js', () =>
    typeof globalThis.marked?.parse === 'function' && typeof globalThis.marked?.parseInline === 'function' && globalThis.marked);
