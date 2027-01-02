import { escapeHtml } from '../utils/format.js';

export function renderTableDesignerSqlPreview({ draft, sqlPreviewVisible: isVisible = false, hasDraft }) {
    const status = !draft ? 'No table selected' : hasDraft ? 'Unsaved changes' : 'No pending changes';
    const sql = draft && isVisible ? escapeHtml(draft.sqlPreview || '-- SQL preview unavailable.') : '';

    return `
    <section class="table-designer-preview shell-section${isVisible ? '' : ' is-collapsed'}">
      <div class="table-designer-preview__header">
        <button
          class="standard-button table-designer-preview__toggle"
          aria-expanded="${isVisible}"
          aria-controls="table-designer-sql"
          data-action="toggle-table-designer-sql-preview"
          data-next-value="${!isVisible}"
          type="button"
        >
          <span class="material-symbols-outlined" aria-hidden="true">${isVisible ? 'expand_more' : 'chevron_right'}</span>
          SQL preview
        </button>
        ${draft && isVisible
            ? `<button class="standard-button" data-action="copy-table-designer-sql" type="button">
                 <span class="material-symbols-outlined" aria-hidden="true">content_copy</span>
                 Copy SQL
               </button>`
            : `<span class="table-designer-preview__status">${status}</span>`
        }
      </div>
      ${draft
          ? `<pre id="table-designer-sql" class="table-designer-preview__body custom-scrollbar" ${isVisible ? '' : 'hidden'}>${sql}</pre>`
          : `<div id="table-designer-sql" class="table-designer-preview__empty" ${isVisible ? '' : 'hidden'}>
               Select a table or create a new one to inspect the generated SQLite statements.
             </div>`
      }
    </section>
  `;
}
