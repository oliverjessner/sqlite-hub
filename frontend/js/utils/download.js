export function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    try {
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
    } finally {
        link.remove();
        URL.revokeObjectURL(url);
    }
    return { filename };
}

export function downloadTextFile({ text, filename, mimeType }) {
    return downloadBlob(new Blob([text], { type: mimeType }), filename);
}
