export function renderTopNav() {
    return `
    <div class="top-nav-shell">
      <button class="top-nav-icon" data-action="toggle-mobile-navigation" type="button"
              aria-label="Main navigation" aria-controls="sidebar" aria-expanded="false">
        <span class="material-symbols-outlined" aria-hidden="true">menu</span>
      </button>
      <a class="top-nav-brand" href="#/connections">SQLite Hub</a>
      <div class="top-nav-actions">
        <button class="top-nav-icon" data-action="toggle-logs" type="button" aria-label="Logs">
          <span class="material-symbols-outlined">receipt_long</span>
        </button>
      </div>
    </div>
  `;
}
