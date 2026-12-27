import { escapeHtml } from '../utils/format.js';

export const databaseActions = {
    open: { label: 'Open Database', icon: 'folder_open', modal: 'open-connection', tone: 'primary' },
    create: { label: 'Create Database', icon: 'note_add', modal: 'create-connection' },
    discover: { label: 'Find Installed Databases', icon: 'manage_search', action: 'open-database-discovery' },
};

export function renderConnectionsActionButton({ label, icon, action = 'open-modal', modal, tone, disabled }) {
    return `
    <button
      class="${tone === 'primary' ? 'signature-button' : 'standard-button'}"
      data-action="${escapeHtml(action)}"
      ${modal ? `data-modal="${escapeHtml(modal)}"` : ''}
      type="button"
      ${disabled ? 'disabled' : ''}
    >
      <span>${escapeHtml(label)}</span>
      <span class="material-symbols-outlined" aria-hidden="true">${escapeHtml(icon)}</span>
    </button>
  `;
}
