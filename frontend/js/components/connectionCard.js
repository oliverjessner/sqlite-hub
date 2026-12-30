import { escapeHtml, formatBytes } from "../utils/format.js";
import { connectionColor } from "./connectionAvatar.js";

const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function formatLastOpened(value, now = new Date()) {
  if (value == null || value === "") return "Never opened";
  const opened = new Date(value);
  if (!Number.isFinite(opened.getTime())) return "Never opened";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const day = opened.toDateString() === now.toDateString() ? "today"
    : opened.toDateString() === yesterday.toDateString() ? "yesterday"
    : dayMonth.format(opened);
  return `Opened ${day} at ${clock.format(opened)}`;
}

function icon(name) {
  return `<span class="material-symbols-outlined" aria-hidden="true">${name}</span>`;
}

function renderPath(path, id) {
  // Preserve the original separator and the immediate parent, including on Windows.
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const directory = path.slice(0, separator + 1);
  const parent = Math.max(directory.lastIndexOf("/", separator - 1), directory.lastIndexOf("\\", separator - 1));
  const prefix = parent > 0 ? "…" + directory.slice(parent) : directory;
  const filename = path.slice(separator + 1);
  return `
    <div class="connection-card__path">
      <span class="connection-card__short-path" aria-hidden="true"><bdi dir="ltr">${escapeHtml(prefix)}<span>${escapeHtml(filename)}</span></bdi></span>
      <button type="button" class="control-icon-button connection-card__copy" data-action="copy-connection-path"
              data-connection-id="${id}" aria-label="Copy path" aria-describedby="connection-path-${id}">${icon("content_copy")}</button>
      <span class="connection-card__full-path" id="connection-path-${id}" role="tooltip">${escapeHtml(path)}</span>
    </div>`;
}

function renderConnectionTags(tags) {
  const valid = Array.isArray(tags) ? tags.filter(tag => String(tag?.name ?? "").trim()) : [];
  if (!valid.length) return "";
  const title = escapeHtml(valid.map(tag => tag.name).join(", "));
  const visible = valid.slice(0, 2).map(tag =>
    `<span class="connection-user-tag">${escapeHtml(tag.name)}</span>`).join("");
  const more = valid.length > 2
    ? `<span class="connection-user-tag connection-user-tag--more">+${valid.length - 2}</span>` : "";
  return `<div class="connection-user-tags" title="${title}">${visible}${more}</div>`;
}

function renderMenu(id, name) {
  return `
    <details class="dropdown-button dropdown-button--align-right" data-dropdown-button>
      <summary class="control-icon-button dropdown-button__toggle connection-card__menu-toggle"
               data-connection-id="${id}" aria-label="Actions for ${name}">${icon("more_horiz")}</summary>
      <div class="dropdown-button__panel connection-card__menu">
        <button class="dropdown-button__item" data-action="edit-connection" data-connection-id="${id}" type="button">
          ${icon("edit")} Edit
        </button>
        <button class="dropdown-button__item" data-action="copy-connection-path" data-connection-id="${id}" type="button">
          ${icon("content_copy")} Copy path
        </button>
        <hr>
        <button class="dropdown-button__item dropdown-button__item--danger" data-action="remove-connection" data-connection-id="${id}" type="button">
          ${icon("delete")} Remove from list
        </button>
      </div>
    </details>`;
}

// Keep a single native primary button for keyboard users. A click on blank
// space or the card's text can use it without nesting other controls in it.
export function cardPrimaryForClick(target) {
  const card = target.closest(".connection-card");
  if (!card || target.closest("details, button, .connection-card__path")) return null;
  // A click outside an open menu dismisses it without switching databases.
  if (document.querySelector(".connection-card details[open]")) return null;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(card, true)) return null;
  return card.querySelector('[data-action="select-connection"]');
}

export function positionCardMenu(details) {
  const panel = details.querySelector(".connection-card__menu");
  const bounds = details.closest("#app-view").getBoundingClientRect();
  const trigger = details.getBoundingClientRect();
  const below = bounds.bottom - trigger.bottom;
  const above = trigger.top - bounds.top;
  panel.classList.toggle("above", below < panel.scrollHeight + 8 && above > below);
  panel.style.maxHeight = `${Math.max(above, below) - 8}px`;
}

export function renderConnectionCard(connection, activeConnectionId) {
  const active = activeConnectionId ? connection.id === activeConnectionId : Boolean(connection.isActive);
  const id = escapeHtml(connection.id);
  const name = escapeHtml(connection.label);
  const color = connectionColor(connection.id);
  // The shared avatar palette includes yellow, reserved here for the active state.
  const iconColor = color === "var(--color-primary-container)" ? "#7eddd4" : color;
  const action = active ? "Open Overview" : "Set Active";
  return `
    <article class="connection-card${active ? " is-active" : ""}" aria-label="${name}">
      <div class="connection-card__header">
        <span class="connection-card__icon" style="color: ${iconColor}">${icon("database")}</span>
        <h3 class="connection-card__name" title="${name}">${name}</h3>
        ${active ? '<span class="connection-card__active">Active</span>' : ""}
        ${renderMenu(id, name)}
      </div>
      ${renderPath(connection.path ?? "", id)}
      <div class="connection-card__meta">
        <span>${formatBytes(connection.sizeBytes)}</span>
        ${connection.readOnly ? `<span class="connection-card__read-only">${icon("lock")} Read only</span>` : ""}
        ${renderConnectionTags(connection.tags)}
        ${connection.isNewlyImported ? '<span class="connection-card__new">NEW</span>' : ""}
      </div>
      <div class="connection-card__footer">
        <span class="connection-card__opened">${icon("schedule")}${formatLastOpened(connection.lastOpenedAt)}</span>
        <button class="${active ? "signature-button" : "standard-button"} connection-card__primary"
                data-action="select-connection" data-connection-id="${id}" type="button" title="${action}">
          ${action} ${icon("arrow_right_alt")}
        </button>
      </div>
    </article>`;
}
