import { escapeHtml } from './format.js';
import { resolveLinkedChartUrl } from '../lib/chartPublicUrl.js';

const FENCED_CODE_PATTERN = /^\s*(```|~~~)/;
const TASK_LINE_PATTERN = /^(\s*)([-*+])\s+\[([ xX])\]\s+(.*?)(\r?)$/;
const SQLITE_HUB_MAGIC_COMMENT_PATTERN =
    /^\s*<!--\s*\/?sqlite-hub:magic(?:\s+[^>]*)?-->\s*$/i;

function decodeBasicHtmlEntities(value = '') {
    return String(value)
        .replace(/&colon;/gi, ':')
        .replace(/&#58;/g, ':')
        .replace(/&#x3a;/gi, ':')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&amp;/gi, '&');
}

function sanitizeRenderedMarkdown(html = '') {
    return String(html).replace(/\s(href|src)=("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, attribute, raw, doubleQuoted, singleQuoted, bare) => {
        const value = doubleQuoted ?? singleQuoted ?? bare ?? '';
        const decodedValue = decodeBasicHtmlEntities(value).trim();

        if (/^(javascript|data|vbscript):/i.test(decodedValue)) {
            return ` ${attribute}="#"`;
        }

        return match;
    });
}

function openRenderedMarkdownLinksInNewTabs(html = '') {
    return String(html).replace(/<a\b([^>]*)>/gi, (match, attributes = '') => {
        const targetAttribute = /\starget\s*=/i.test(attributes) ? '' : ' target="_blank"';
        const relAttribute = /\srel\s*=/i.test(attributes) ? '' : ' rel="noopener noreferrer"';

        return `<a${attributes}${targetAttribute}${relAttribute}>`;
    });
}

function renderFallbackMarkdown(markdown = '') {
    const lines = String(markdown).split(/\r?\n/);
    const html = [];
    let listItems = [];
    let listTag = 'ul';

    const flushList = () => {
        if (!listItems.length) {
            return;
        }

        html.push(`<${listTag}>${listItems.map(item => `<li>${item}</li>`).join('')}</${listTag}>`);
        listItems = [];
        listTag = 'ul';
    };

    for (const line of lines) {
        const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
        const unorderedMatch = line.match(/^\s*[-*+]\s+(.+)$/);
        const orderedMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);

        if (headingMatch) {
            flushList();
            const level = Math.min(6, headingMatch[1].length);
            html.push(`<h${level}>${escapeHtml(headingMatch[2])}</h${level}>`);
            continue;
        }

        if (unorderedMatch) {
            if (listItems.length && listTag !== 'ul') {
                flushList();
            }
            listTag = 'ul';
            listItems.push(escapeHtml(unorderedMatch[1]));
            continue;
        }

        if (orderedMatch) {
            if (listItems.length && listTag !== 'ol') {
                flushList();
            }
            listTag = 'ol';
            listItems.push(escapeHtml(orderedMatch[1]));
            continue;
        }

        flushList();

        if (line.trim()) {
            html.push(`<p>${escapeHtml(line)}</p>`);
        }
    }

    flushList();
    return html.join('\n');
}

function escapeMarkdownHtmlOutsideFences(markdown = '') {
    const lines = String(markdown ?? '').split('\n');
    let inFence = false;

    return lines
        .map(line => {
            if (FENCED_CODE_PATTERN.test(line)) {
                inFence = !inFence;
                return line;
            }

            return inFence ? line : escapeHtml(line);
        })
        .join('\n');
}

function resolveInlineImage(token, databaseId) {
    if (token.type !== 'image') return;
    const chart = resolveLinkedChartUrl(token.href);
    if (chart && chart.databaseId === databaseId) token.href = chart.path;
}

function renderMarkdownBlock(markdown, databaseId) {
    const source = escapeMarkdownHtmlOutsideFences(markdown);
    const markedRuntime = globalThis.marked;
    const parser = typeof markedRuntime?.parse === 'function' ? markedRuntime.parse.bind(markedRuntime) : null;

    if (!parser) {
        return renderFallbackMarkdown(markdown);
    }

    return openRenderedMarkdownLinksInNewTabs(sanitizeRenderedMarkdown(
        parser(source, {
            async: false,
            breaks: false,
            gfm: true,
            walkTokens: token => resolveInlineImage(token, databaseId),
        }),
    ));
}

function renderMarkdownInline(markdown, databaseId) {
    const source = escapeHtml(markdown);
    const markedRuntime = globalThis.marked;
    const parser =
        typeof markedRuntime?.parseInline === 'function' ? markedRuntime.parseInline.bind(markedRuntime) : null;

    if (!parser) {
        return source;
    }

    return openRenderedMarkdownLinksInNewTabs(sanitizeRenderedMarkdown(
        parser(source, {
            async: false,
            breaks: false,
            gfm: true,
            walkTokens: token => resolveInlineImage(token, databaseId),
        }),
    ));
}

function renderTaskList(items, databaseId) {
    if (!items.length) {
        return '';
    }

    return `
      <ul class="document-markdown-task-list">
        ${items
            .map(item => {
                const checked = item.checked;

                return `
                  <li class="document-markdown-task-item ${checked ? 'is-checked' : ''}">
                    <label class="document-markdown-task-label">
                      <input
                        ${checked ? 'checked' : ''}
                        class="document-markdown-task-checkbox"
                        data-action="toggle-document-todo"
                        data-line-index="${escapeHtml(String(item.lineIndex))}"
                        type="checkbox"
                      />
                      <span class="document-markdown-task-text">${renderMarkdownInline(item.text, databaseId)}</span>
                    </label>
                  </li>
                `;
            })
            .join('')}
      </ul>
    `;
}

// Insert Chart writes a standalone image. Only these lines get a repair
// action, so replacing a chart cannot remove adjacent text or inline code.
function parseChartLine(line) {
    const match = /^ {0,3}!\[((?:\\.|[^\\\]\r\n])*)\]\(([^\s)]+)\)[ \t]*\r?$/.exec(line);
    if (!match) return null;
    const chart = resolveLinkedChartUrl(match[2]);
    if (!chart) return null;
    const name = match[1].replace(/\\([\\[\]])/g, '$1') || `Chart ${chart.id}`;
    return { ...chart, name };
}

export function getLinkedChartRange(markdown, lineIndex) {
    const lines = markdown.split('\n');
    const index = Number(lineIndex);
    if (!Number.isInteger(index) || index < 0 || index >= lines.length || isLineInsideFencedCode(lines, index)) {
        return null;
    }
    const line = lines[index];
    const chart = parseChartLine(line);
    if (!chart) return null;
    const source = line.trim();
    let start = line.indexOf(source);
    for (let i = 0; i < index; i += 1) start += lines[i].length + 1;
    return { path: chart.path, source, start, end: start + source.length };
}

function renderLinkedChart(chart, lineIndex, databaseId) {
    const local = chart.databaseId === databaseId;
    const name = escapeHtml(chart.name);
    return `
      <div data-linked-chart>
        ${local ? `<img data-linked-chart-image src="${escapeHtml(chart.path)}" alt="${name}" loading="lazy">` : ''}
        <div class="document-chart-missing" data-linked-chart-missing role="status" ${local ? 'hidden' : ''}>
          <strong>Linked chart unavailable</strong>
          <span>${name} · ${local ? 'Open the chart in Charts to publish its PNG, or choose another chart.' : 'This chart belongs to another database.'}</span>
          <button class="standard-button" data-action="relink-document-chart" type="button"
                  data-line-index="${lineIndex}" data-chart-path="${escapeHtml(chart.path)}">Relink chart</button>
        </div>
      </div>
    `;
}

export function renderMarkdownPreview(markdown = '', databaseId = '') {
    const lines = String(markdown ?? '').split('\n');
    const blocks = [];
    let markdownLines = [];
    let taskItems = [];
    let inFence = false;

    const flushMarkdown = () => {
        if (!markdownLines.length) {
            return;
        }

        blocks.push(renderMarkdownBlock(markdownLines.join('\n'), databaseId));
        markdownLines = [];
    };

    const flushTasks = () => {
        if (!taskItems.length) {
            return;
        }

        blocks.push(renderTaskList(taskItems, databaseId));
        taskItems = [];
    };

    lines.forEach((line, lineIndex) => {
        if (!inFence && SQLITE_HUB_MAGIC_COMMENT_PATTERN.test(line)) {
            flushTasks();
            flushMarkdown();
            return;
        }

        const fenceLine = FENCED_CODE_PATTERN.test(line);

        if (fenceLine) {
            flushTasks();
            markdownLines.push(line);
            inFence = !inFence;
            return;
        }

        if (!inFence) {
            const chart = parseChartLine(line);
            if (chart) {
                flushTasks();
                flushMarkdown();
                blocks.push(renderLinkedChart(chart, lineIndex, databaseId));
                return;
            }

            const taskMatch = line.match(TASK_LINE_PATTERN);

            if (taskMatch) {
                flushMarkdown();
                taskItems.push({
                    checked: taskMatch[3].toLowerCase() === 'x',
                    lineIndex,
                    text: taskMatch[4],
                });
                return;
            }
        }

        flushTasks();
        markdownLines.push(line);
    });

    flushTasks();
    flushMarkdown();

    return blocks.join('\n').trim() || '<p class="document-markdown-empty">Empty document</p>';
}

function isLineInsideFencedCode(lines, lineIndex) {
    let inFence = false;

    for (let index = 0; index < lineIndex; index += 1) {
        if (FENCED_CODE_PATTERN.test(lines[index] ?? '')) {
            inFence = !inFence;
        }
    }

    return inFence;
}

export function toggleMarkdownTodoLine(markdown = '', lineIndex) {
    const lines = String(markdown ?? '').split('\n');
    const numericLineIndex = Number(lineIndex);

    if (!Number.isInteger(numericLineIndex) || numericLineIndex < 0 || numericLineIndex >= lines.length) {
        return String(markdown ?? '');
    }

    if (isLineInsideFencedCode(lines, numericLineIndex)) {
        return String(markdown ?? '');
    }

    const line = lines[numericLineIndex];
    const match = line.match(TASK_LINE_PATTERN);

    if (!match) {
        return String(markdown ?? '');
    }

    const nextMarker = match[3].toLowerCase() === 'x' ? ' ' : 'x';
    lines[numericLineIndex] = `${match[1]}${match[2]} [${nextMarker}] ${match[4]}${match[5]}`;

    return lines.join('\n');
}
