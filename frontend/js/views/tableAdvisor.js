import {
    escapeHtml,
    formatDateTime,
    formatNumber,
    highlightSql,
} from '../utils/format.js';
import { renderStatusBadge, renderVirtualTableBadge } from '../components/badges.js';
import { renderWorkspaceOpenDropdown } from '../components/workspaceOpenDropdown.js';
import { dataTablePath } from '../router.js';

const CATEGORY_LABELS = {
    schema: 'Schema',
    constraints: 'Constraints',
    performance: 'Performance',
    'data-quality': 'Data Quality',
    documentation: 'Documentation',
};

const CATEGORY_ORDER = ['schema', 'constraints', 'performance', 'data-quality', 'documentation'];
const SCOPE_LABELS = { schema: 'Schema only', sample: 'Sample', full: 'Full table' };

function getScoreClass(score) {
    if (score >= 80) {
        return 'text-primary-container';
    }

    if (score >= 60) {
        return 'text-on-surface';
    }

    return 'text-error';
}

function renderError(error) {
    if (!error) {
        return '';
    }

    return `
      <div class="border border-error/20 bg-error-container/10 px-6 py-5 text-sm text-on-surface" role="alert">
        <div class="font-body text-xs font-bold uppercase tracking-[0.18em] text-error">
          ${escapeHtml(error.code ?? 'REQUEST_FAILED')}
        </div>
        <div class="mt-2">${escapeHtml(error.message ?? 'Request failed.')}</div>
      </div>
    `;
}

function renderRatingBadge(label, value, className) {
    const rating = value.charAt(0).toUpperCase() + value.slice(1);
    return `<span class="inline-flex items-center border px-2 py-1 font-mono text-xs font-bold ${className}">${escapeHtml(`${label}: ${rating}`)}</span>`;
}

function renderSeverityBadge(severity = 'info') {
    const normalized = String(severity ?? 'info').toLowerCase();
    const className =
        normalized === 'critical'
            ? 'border-error/35 bg-error-container/25 text-error'
            : normalized === 'warning'
              ? 'border-primary-container/35 bg-primary-container/15 text-primary-container'
              : 'border-outline-variant/20 bg-surface-container-lowest text-on-surface-variant';

    return renderRatingBadge('Issue severity', normalized, className);
}

function renderRiskBadge(risk = 'low') {
    const normalized = String(risk ?? 'low').toLowerCase();
    const className =
        normalized === 'high'
            ? 'border-error/35 text-error'
            : normalized === 'medium'
              ? 'border-primary-container/35 text-primary-container'
              : 'border-outline-variant/20 text-on-surface-variant/70';

    return renderRatingBadge('Change risk', normalized, className);
}

function renderFixWarnings(warnings = [], severity = 'warning') {
    if (!warnings.length) {
        return '';
    }

    const critical = String(severity).toLowerCase() === 'critical';

    return `
      <div class="mt-4 border ${critical ? 'border-error/30 bg-error-container/15 text-error' : 'border-primary-container/25 bg-primary-container/10 text-on-surface'} px-4 py-3">
        <div class="flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-[0.18em]">
          <span class="material-symbols-outlined text-base">warning</span>
          Possible impact
        </div>
        <ul class="mt-2 list-disc space-y-1 pl-5 text-xs leading-5">
          ${warnings.map(warning => `<li>${escapeHtml(warning)}</li>`).join('')}
        </ul>
      </div>
    `;
}

function renderTableList(state) {
    const { selectedTableName } = state.tableAdvisor;
    const tables = (state.tableAdvisor.tables ?? []).filter(table => !table?.isShadow);

    if (state.tableAdvisor.loading && !tables.length) {
        return `
          <div class="px-4 py-6 text-sm text-on-surface-variant/45">
            Loading tables...
          </div>
        `;
    }

    if (!tables.length) {
        return `
          <div class="px-4 py-6 text-sm text-on-surface-variant/45">
            No tables found.
          </div>
        `;
    }

    return `
      <div class="subnavi-list custom-scrollbar">
        ${tables
            .map(table => {
                const isActive = table.name === selectedTableName;

                return `
                  <a
                    class="table-designer-sidebar__item subnavi-item block border px-4 py-3 text-left transition-colors ${
                        isActive
                            ? 'is-active border-primary-container/30 bg-surface-container-high'
                            : 'border-outline-variant/10 bg-surface-container-lowest hover:bg-surface-container-high'
                    }"
                    href="#/table-advisor/${encodeURIComponent(table.name)}"
                    title="${escapeHtml(table.name)}"
                  >
                    <div class="flex min-w-0 items-center gap-2">
                      <div class="table-designer-sidebar__item-name min-w-0 flex-1 ${isActive ? 'is-active' : ''}">
                        ${escapeHtml(table.name)}
                      </div>
                      ${renderVirtualTableBadge(table)}
                    </div>
                    <div class="table-designer-sidebar__item-meta">
                      ${escapeHtml(formatNumber(table.columnCount ?? 0))} columns
                    </div>
                  </a>
                `;
            })
            .join('')}
      </div>
    `;
}

export function renderAdvisorProgress({ running, progress, sample }) {
    if (!running) return '';
    const { completed, total, columnName } = progress ?? {};
    const measured = Number.isInteger(total) && total > 0 &&
        Number.isInteger(completed) && completed >= 0 && completed <= total;

    return `
      <div class="space-y-2" data-advisor-progress role="status" aria-atomic="true">
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>
            ${sample ? 'Analyzing sample' : 'Analyzing full table'}
            ${measured ? ` · ${formatNumber(completed)} of ${formatNumber(total)} ${total === 1 ? 'column' : 'columns'}` : '…'}
          </span>
          ${columnName ? `
            <span class="min-w-0 break-words text-on-surface-variant">
              ${completed === 0 ? 'First column' : 'Last completed'} · <strong>${escapeHtml(columnName)}</strong>
            </span>
          ` : ''}
        </div>
        <progress class="w-full" aria-label="Columns analyzed"
                  ${measured ? `value="${completed}" max="${total}"` : ''}></progress>
      </div>
    `;
}

function renderAnalysisControls(advisor) {
    const { result, lastAnalysis, running, sample, cancelled } = advisor;
    const scope = result.scope ?? 'full';
    const last = result.analyzedAt ? result : lastAnalysis;
    const disabled = running || advisor.loading || !result.canAnalyze ? 'disabled' : '';
    const issueCount = result.issueCount ?? result.issues?.length ?? 0;
    const description = result.canAnalyze === false
        ? 'Data analysis is unavailable for this protected table.'
        : scope === 'schema'
          ? 'These findings cover the schema only. Analyze all rows to see the table health score.'
          : scope === 'sample'
            ? 'Data checks cover only this sample and may miss issues in other rows.'
            : '';

    return `
      <section class="shell-section space-y-3 p-4" aria-label="Table analysis" data-advisor-controls>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <h2 class="min-w-0 break-words font-bold">${escapeHtml(result.tableName)}</h2>
            <span data-advisor-scope="${escapeHtml(scope)}">${renderStatusBadge(SCOPE_LABELS[scope], scope === 'sample' ? 'primary' : 'muted')}</span>
            ${scope === 'schema' ? `<span class="text-xs">${formatNumber(issueCount)} ${issueCount === 1 ? 'issue' : 'issues'}</span>` : ''}
          </div>
          ${last?.analyzedAt ? `
            <span class="text-xs text-on-surface-variant" data-advisor-last-analysis>
              Last data analysis · ${escapeHtml(SCOPE_LABELS[last.scope ?? scope])} ·
              <time datetime="${escapeHtml(last.analyzedAt)}">${escapeHtml(formatDateTime(last.analyzedAt))}</time>
            </span>
          ` : ''}
        </div>
        ${description ? `<p class="text-sm leading-5 text-on-surface-variant">${description}</p>` : ''}
        <div class="flex flex-wrap items-center gap-3">
          <div class="min-w-0">
            <label class="standard-checkbox">
              <input type="checkbox" data-bind="advisor-sample" ${sample ? 'checked' : ''} ${disabled} />
              <span>Sample the first 1,000 rows</span>
            </label>
          </div>
          <button class="signature-button" type="button" data-action="analyze-table-data" ${disabled}>Analyze data</button>
          ${running ? '<button class="standard-button" type="button" data-action="cancel-table-analysis">Cancel</button>' : ''}
        </div>
        ${renderAdvisorProgress(advisor)}
        ${cancelled && !running ? `
          <p class="text-sm text-on-surface-variant" role="status" data-advisor-cancelled>Analysis cancelled. Previous findings are still shown.</p>
        ` : ''}
        ${renderError(advisor.analysisError)}
      </section>
    `;
}

function renderSummary(result) {
    if (result.scope === 'schema') return '';
    const sample = result.scope === 'sample';
    const showScore = !sample && Number.isFinite(result.score);

    return `
      <div class="grid grid-cols-1 gap-3 ${showScore ? 'md:grid-cols-3' : 'md:grid-cols-2'}">
        ${showScore ? `
          <div class="border border-outline-variant/10 bg-surface-container-low px-4 py-3" data-advisor-score>
            <div class="font-mono text-[10px] uppercase tracking-[0.2em] text-on-surface-variant/55">Table health score</div>
            <div class="mt-2 text-3xl font-black ${getScoreClass(result.score)}">${formatNumber(result.score)}</div>
            <p class="mt-2 text-xs leading-5 text-on-surface-variant">
              Start at 100. Subtract 20 points per critical issue, 8 per warning and 2 per info item. Minimum 0.
            </p>
          </div>
        ` : ''}
        <div class="border border-outline-variant/10 bg-surface-container-low px-4 py-3">
          <div class="font-mono text-[10px] uppercase tracking-[0.2em] text-on-surface-variant/55">Issues</div>
          <div class="mt-2 text-3xl font-black text-on-surface">${formatNumber(result.issueCount ?? result.issues?.length ?? 0)}</div>
        </div>
        <div class="border border-outline-variant/10 bg-surface-container-low px-4 py-3" data-advisor-rows>
          <div class="font-mono text-[10px] uppercase tracking-[0.2em] text-on-surface-variant/55">
            ${sample ? 'Sample rows' : 'Rows analyzed'}
          </div>
          <div class="mt-2 text-3xl font-black text-on-surface">
            ${Number.isFinite(result.rowCount) ? formatNumber(result.rowCount) : 'Unknown'}
          </div>
        </div>
      </div>
    `;
}

function renderIssue(issue = {}) {
    const sql = String(issue.sql ?? '').trim();
    const fixAvailable = Boolean(issue.fixAvailable && sql);

    return `
      <article class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-4">
        ${renderSeverityBadge(issue.severity)}
        <h4 class="mt-3 text-lg font-black text-on-surface">${escapeHtml(issue.title ?? 'Advisor issue')}</h4>
        <div class="mt-3 grid grid-cols-1 gap-3 text-sm leading-6 text-on-surface-variant/75 lg:grid-cols-3">
          <div>
            <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/45">Explanation</div>
            <p class="mt-1">${escapeHtml(issue.explanation ?? '')}</p>
          </div>
          <div>
            <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/45">Evidence</div>
            <p class="mt-1">${escapeHtml(issue.evidence ?? '')}</p>
          </div>
          <div data-advisor-recommendation>
            <div class="font-mono text-[10px] uppercase tracking-[0.18em] text-on-surface-variant/45">Recommendation</div>
            <p class="mt-1">${escapeHtml(issue.recommendation ?? '')}</p>
            <div class="mt-2">${renderRiskBadge(issue.risk)}</div>
          </div>
        </div>
        ${renderFixWarnings(issue.warnings ?? [], issue.severity)}
        ${
            fixAvailable
                ? `<details class="group mt-4 border border-outline-variant/10 bg-surface-container-low">
                    <summary class="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-primary-container">
                      <span class="flex items-center gap-2">
                        <span class="material-symbols-outlined text-base transition-transform group-open:rotate-90">chevron_right</span>
                        Show SQL
                      </span>
                      <span>${escapeHtml(issue.queryOrigin ?? 'Generated by Advisor')}</span>
                    </summary>
                    <pre class="custom-scrollbar max-h-64 overflow-auto whitespace-pre-wrap border-t border-outline-variant/10 px-3 py-3 text-xs leading-6 text-on-surface"><code>${highlightSql(
                        sql,
                    )}</code></pre>
                    <div class="flex flex-wrap items-center justify-end gap-2 border-t border-outline-variant/10 px-3 py-3">
                      <button
                        class="standard-button min-h-8 px-3 py-1 text-[10px]"
                        data-action="copy-table-advisor-sql"
                        data-issue-id="${escapeHtml(issue.id ?? '')}"
                        type="button"
                      >
                        <span class="material-symbols-outlined text-sm">content_copy</span>
                        Copy SQL
                      </button>
                      <button
                        class="signature-button min-h-8 px-3 py-1 text-[10px]"
                        data-action="insert-table-advisor-sql"
                        data-issue-id="${escapeHtml(issue.id ?? '')}"
                        type="button"
                      >
                        <span class="material-symbols-outlined text-sm">edit_note</span>
                        Insert into SQL Editor
                      </button>
                      ${
                          issue.severity === 'critical' && issue.backupRecommended
                              ? `<button
                                  class="standard-button min-h-8 px-3 py-1 text-[10px]"
                                  data-action="backup-and-insert-table-advisor-sql"
                                  data-issue-id="${escapeHtml(issue.id ?? '')}"
                                  type="button"
                                >
                                  <span class="material-symbols-outlined text-sm">backup</span>
                                  Create backup and insert into editor
                                </button>`
                              : ''
                      }
                    </div>
                  </details>`
                : `<div class="mt-4 border border-outline-variant/15 bg-surface-container-low px-3 py-3 text-xs leading-5 text-on-surface-variant/70">
                    <span class="font-mono font-bold uppercase tracking-[0.14em] text-on-surface-variant/50">No automatic SQL fix</span>
                    <p class="mt-1">${escapeHtml(issue.fixUnavailableReason ?? 'No complete, context-safe SQL fix is available.')}</p>
                  </div>`
        }
      </article>
    `;
}

function renderIssues(result = {}) {
    const issues = result.issues ?? [];

    if (!issues.length) {
        const empty = result.scope === 'schema'
            ? 'No schema issues found.'
            : result.scope === 'sample'
              ? 'No issues found in this sample.'
              : 'No table advisor issues found for this table.';
        return `
          <div class="border border-outline-variant/10 bg-surface-container-lowest px-4 py-6 text-sm leading-6 text-on-surface-variant/70">
            ${empty}
          </div>
        `;
    }

    return CATEGORY_ORDER.map(category => {
        const categoryIssues = issues.filter(issue => issue.category === category);

        if (!categoryIssues.length) {
            return '';
        }

        return `
          <section class="space-y-3">
            <div class="flex items-center justify-between gap-3 border-b border-outline-variant/10 pb-2">
              <h3 class="font-mono text-[11px] uppercase tracking-[0.22em] text-primary-container">
                ${escapeHtml(CATEGORY_LABELS[category] ?? category)}
              </h3>
              <div class="font-mono text-[10px] uppercase tracking-[0.16em] text-on-surface-variant/45">
                ${escapeHtml(formatNumber(categoryIssues.length))}
              </div>
            </div>
            ${categoryIssues.map(issue => renderIssue(issue)).join('')}
          </section>
        `;
    }).join('');
}

function renderAdvisorBody(state) {
    const advisor = state.tableAdvisor;

    if (advisor.error) {
        return renderError(advisor.error);
    }

    if (advisor.loading && !advisor.result) {
        return `
          <div class="flex min-h-[280px] items-center justify-center border border-outline-variant/10 bg-surface-container-low">
            <div class="text-center text-on-surface-variant/40">
              <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
              <p class="font-mono text-[10px] uppercase tracking-[0.22em]">LOADING_TABLES</p>
            </div>
          </div>
        `;
    }

    if (!advisor.selectedTableName) {
        return `
          <div class="border border-dashed border-outline-variant/20 bg-surface-container-low px-8 py-10 text-center">
            <span class="material-symbols-outlined mb-3 text-5xl text-on-surface-variant/25">troubleshoot</span>
            <p class="font-body text-xl font-black uppercase tracking-tight text-primary-container">
              No table selected
            </p>
          </div>
        `;
    }

    if (advisor.analysisLoading) {
        return `
          <div class="flex min-h-[280px] items-center justify-center border border-outline-variant/10 bg-surface-container-low">
            <div class="text-center text-on-surface-variant/40">
              <span class="material-symbols-outlined mb-3 text-4xl">progress_activity</span>
              <p role="status" class="font-mono text-[10px] uppercase tracking-[0.22em]">Loading schema…</p>
            </div>
          </div>
        `;
    }

    if (!advisor.result) {
        return renderError(advisor.analysisError);
    }

    return `
      <div class="space-y-6">
        ${renderAnalysisControls(advisor)}
        ${renderSummary(advisor.result)}
        ${renderIssues(advisor.result)}
      </div>
    `;
}

function renderToolbar(state) {
    const tableName = state.tableAdvisor.selectedTableName;

    return `
      <header class="workspace-header">
        <div class="min-w-0">
          <div class="font-mono text-[10px] uppercase tracking-[0.26em] text-primary-container/70">
            Local analysis
          </div>
          <h1 class="mt-1 truncate font-body text-3xl font-black uppercase tracking-tight text-primary-container">
            Table Advisor
          </h1>
        </div>
        <div class="ml-auto flex flex-wrap items-center justify-end gap-3">
          ${renderWorkspaceOpenDropdown({
              tableName: tableName ?? '',
              destinations: [
                  {
                      icon: 'table_rows',
                      key: 'data',
                      label: 'Tables',
                      target: name => dataTablePath('browse', name, state.connections?.active?.id),
                  },
                  {
                      icon: 'account_tree',
                      key: 'structure',
                      label: 'Structure',
                      target: name => `/structure/${encodeURIComponent(name)}`,
                  },
                  {
                      icon: 'table_chart',
                      key: 'table-designer',
                      label: 'Table Designer',
                      target: name => `/table-designer/${encodeURIComponent(name)}`,
                  },
                  {
                      key: 'sql-editor',
                  },
              ],
          })}
          <button class="standard-button" data-action="refresh-view" type="button">
            <span class="material-symbols-outlined text-sm" aria-hidden="true">refresh</span>
            Refresh schema
          </button>
        </div>
      </header>
    `;
}

export function renderTableAdvisorView(state) {
    return {
        main: `
          <section class="view-surface flex h-full min-h-full min-h-0 flex-col overflow-hidden bg-surface-container">
            <div class="data-view-grid data-view-grid--with-subnavi">
              <aside class="subnavi-panel border-r border-outline-variant/10 bg-surface-low">
                <div class="subnavi-header">
                  <div>
                    <div class="subnavi-header-title">Tables</div>
                    <div class="subnavi-header-details">
                      total ${escapeHtml(formatNumber(state.tableAdvisor.tables.length))}
                    </div>
                  </div>
                </div>
                ${renderTableList(state)}
              </aside>
              <section class="flex min-h-0 flex-col overflow-hidden">
                ${renderToolbar(state)}
                <div class="custom-scrollbar min-h-0 flex-1 overflow-auto p-6">
                  ${renderAdvisorBody(state)}
                </div>
              </section>
            </div>
          </section>
        `,
        panel: '',
    };
}
