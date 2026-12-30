import { downloadBlob, downloadTextFile } from "../utils/download.js";
import { replaceChildrenFromRenderedMarkup as render } from "../utils/dom.js";
import { formatBytes, formatNumber } from "../utils/format.js";

const platforms = new Map([
  ["darwin", ["macOS", "my Mac"]],
  ["win32", ["Windows", "my Windows PC"]],
  ["linux", ["Linux", "my Linux computer"]],
  ["other", ["Other OS", "my computer"]],
]);
const profiles = new Map([
  ["default", "Default folders"],
  ["custom", "Custom folders"],
  ["mixed", "Mixed folders"],
]);

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

// Only known labels and validated numbers can reach the share surface.
export function wrappedSummary(result) {
  if (result?.schemaVersion !== 1 || !platforms.has(result.platform) || !profiles.has(result.profile)) return null;
  const { databaseCount, totalSizeBytes, largestDatabaseBytes, extensionlessCount,
    estimatedAppCount, scannedFileCount, inaccessibleCount } = result;
  if (![databaseCount, totalSizeBytes, largestDatabaseBytes, extensionlessCount,
    scannedFileCount, inaccessibleCount].every(isCount) || extensionlessCount > databaseCount ||
    (estimatedAppCount !== null && !isCount(estimatedAppCount))) return null;

  const [os, device] = platforms.get(result.platform);
  const scope = result.profile === "default" ? `in ${device}’s app folders`
    : result.profile === "mixed" ? `in app folders and other folders I chose on ${device}`
    : `in folders I chose on ${device}`;
  const count = formatNumber(databaseCount);
  const without = formatNumber(extensionlessCount);
  const files = databaseCount === 1 ? "SQLite file" : "SQLite files";
  const coverage = inaccessibleCount
    ? `${formatNumber(inaccessibleCount)} unreadable ${inaccessibleCount === 1 ? "entry" : "entries"}` : "";
  const stats = [["Total size", formatBytes(totalSizeBytes)], ["Largest file", formatBytes(largestDatabaseBytes)]];
  if (estimatedAppCount !== null) stats.push(["Estimated apps", formatNumber(estimatedAppCount)]);

  const extension = databaseCount === 0 ? ""
    : databaseCount === 1 ? (extensionlessCount ? " It had no file extension." : " It had a file extension.")
    : ` ${without} had no file extension.`;
  const limitation = coverage ? ` The scan had limited coverage (${coverage}).` : "";
  const text = result.status === "completed"
    ? `SQLite Hub found ${count} ${files} ${scope}.${extension}${limitation} How many are on yours?` : null;

  return {
    count, files, stats, coverage, text, os, profile: profiles.get(result.profile),
    withExtension: formatNumber(databaseCount - extensionlessCount), without,
    share: databaseCount ? extensionlessCount / databaseCount : null,
    scanned: `${formatNumber(scannedFileCount)} ${scannedFileCount === 1 ? "file" : "files"} scanned`,
  };
}

// Keep the preview and exported PNG identical. All graphics use local canvas primitives.
function drawCard(canvas, view) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const yellow = "#fce300", cyan = "#00dce1", white = "#f6f5f2", gray = "#c2bfbb";
  const ink = "#131313";
  const mono = "ui-monospace, 'SFMono-Regular', Consolas, monospace";
  function label(text, x, y, width, size, color, weight = 700, align = "left", family = "system-ui, sans-serif") {
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.font = `${weight} ${size}px ${family}`;
    const measured = ctx.measureText(text).width;
    if (measured > width) ctx.font = `${weight} ${Math.floor(size * width / measured)}px ${family}`;
    ctx.fillText(text, x, y);
  }

  ctx.fillStyle = ink;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#36352b";
  for (let x = 56; x <= 640; x += 16) {
    for (let y = 138; y < 332; y += 16) ctx.fillRect(x, y, 2, 2);
  }
  ctx.fillStyle = yellow;
  ctx.fill(new Path2D("M63 40 H112 L87 65 H104 L58 108 L70 77 H51 Z"));
  label("SQLite Wrapped", 128, 88, 514, 53, white, 850);
  label(`${view.os}  /  ${view.profile.toUpperCase()}`, 1144, 82, 470, 27, gray, 600, "right", mono);

  label(view.count, 47, 300, 584, 220, yellow, 900);
  label(`${view.files} found`, 56, 363, 570, 42, white, 750);
  const three = view.stats.length === 3;
  view.stats.forEach(([name, value], i) => {
    const y = three ? 192 + i * 81 : 213 + i * 96;
    if (i > 0) {
      ctx.fillStyle = "#40403e";
      ctx.fillRect(672, y - (three ? 54 : 62), 472, 2);
    }
    label(name, 672, y, 222, 29, gray, 500);
    label(value, 1144, y, 228, 44, white, 800, "right");
  });

  // Label both ends so the comparison also works without color.
  ctx.fillStyle = view.share === null ? "#383837" : cyan;
  ctx.fillRect(56, 414, 1088, 30);
  ctx.fillStyle = yellow;
  if (view.share !== null) ctx.fillRect(56, 414, 1088 * view.share, 30);
  label(`${view.without} without extension`, 56, 497, 528, 36, yellow);
  label(`${view.withExtension} with extension`, 1144, 497, 528, 36, cyan, 700, "right");

  ctx.fillStyle = "#40403e";
  ctx.fillRect(56, 537, 1088, 2);
  label("SQLite Hub  /  oliverjessner.at/sqlite-hub", 56, 594, 614, 24, gray, 600, "left", mono);
  label(view.coverage ? `Limited scan · ${view.coverage}` : view.scanned,
    1144, 594, 452, 25, view.coverage ? yellow : gray, 600, "right");
  return true;
}

function pngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG encoding failed.")), "image/png");
  });
}

async function shareCard(action, canvas, text, isCurrent) {
  if (action === "copy-text") {
    try {
      await navigator.clipboard.writeText(text);
      return "Text copied.";
    } catch {
      if (!isCurrent()) return;
      downloadTextFile({ text, filename: "sqlite-wrapped.txt", mimeType: "text/plain;charset=utf-8" });
      return "Clipboard unavailable. Text download started.";
    }
  }

  const png = pngBlob(canvas);
  if (action === "copy-image") {
    try {
      // Pass the promise to preserve transient user activation in WebKit.
      if (navigator.clipboard?.write && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        return "Image copied.";
      }
    } catch {
      // Clipboard access may be refused even when the API is present.
    }
  }
  const blob = await png;
  if (!isCurrent()) return;
  downloadBlob(blob, "sqlite-wrapped.png");
  return action === "copy-image" ? "Clipboard unavailable. PNG download started." : "PNG download started.";
}

const messages = new Map([
  ["starting", "Starting the scan…"],
  ["cancelled", "Scan cancelled. Run a complete scan to create a shareable card."],
  ["expired", "This scan has expired. Scan again to create a new card."],
  ["failed", "The scan failed. No card was created."],
]);

export function createWrappedPanel(container) {
  let previous;
  let revision = 0;
  let text;
  const panel = document.createElement("section");
  panel.className = "sqlite-wrapped";
  render(panel, `
    <h2>SQLite Wrapped</h2>
    <div class="sqlite-wrapped__intro">
      <img src="/assets/images/logo.webp" alt="" width="96" height="96">
      <p>See how many SQLite files are in the folders you scan, how much space they use and how many have no extension.</p>
    </div>
    <div class="sqlite-wrapped__summary" hidden>
      <p class="sqlite-wrapped__scope"></p>
      <strong data-wrapped-count></strong>
      <p class="sqlite-wrapped__caption"></p>
      <div class="sqlite-wrapped__track" aria-hidden="true"><div></div></div>
      <div class="sqlite-wrapped__legend"><span></span><span></span></div>
      <dl></dl>
      <p class="sqlite-wrapped__coverage"></p>
    </div>
    <div class="sqlite-wrapped__share" hidden>
      <canvas width="1200" height="630" role="img" aria-label="SQLite Wrapped PNG preview"></canvas>
      <div class="sqlite-wrapped__actions">
        <button type="button" class="signature-button" data-wrapped-action="copy-image">Copy image</button>
        <button type="button" class="standard-button" data-wrapped-action="save-png">Save PNG</button>
        <button type="button" class="standard-button" data-wrapped-action="copy-text">Copy text</button>
      </div>
      <p class="sqlite-wrapped__feedback" role="status"></p>
      <details>
        <summary>Preview text</summary>
        <p data-wrapped-text></p>
      </details>
    </div>
    <p class="sqlite-wrapped__note"></p>`);
  container.replaceChildren(panel);
  const find = name => panel.querySelector(name);
  const share = find(".sqlite-wrapped__share");
  const canvas = find("canvas");
  const feedback = find('[role="status"]');

  async function onClick(event) {
    const action = event.target.closest("[data-wrapped-action]")?.dataset.wrappedAction;
    if (!text || !action) return;
    const current = revision;
    const isCurrent = () => current === revision;
    feedback.textContent = "";
    try {
      const message = await shareCard(action, canvas, text, isCurrent);
      if (isCurrent()) feedback.textContent = message;
    } catch {
      if (isCurrent()) feedback.textContent = "Could not export. Try again or copy the caption from Preview text.";
    }
  }
  share.addEventListener("click", onClick);

  function update(result) {
    const view = wrappedSummary(result);
    const status = result?.status;
    const key = JSON.stringify([status, view]);
    if (key === previous) return;
    previous = key;
    revision += 1;
    feedback.textContent = "";
    text = view?.text;
    const running = status === "running";
    const note = find(".sqlite-wrapped__note");
    const privacy = "The card shows totals, the operating system and scan scope. Names and paths stay private.";
    find(".sqlite-wrapped__intro").hidden = result != null;
    find(".sqlite-wrapped__summary").hidden = !view || (!running && !text);
    share.hidden = !text;
    find("[data-wrapped-text]").textContent = text ?? "";
    if (!text) find("details").open = false;
    if (!view || (!running && !text)) {
      note.textContent = result == null ? privacy : messages.get(status) ?? "No shareable result is available.";
      return;
    }
    find(".sqlite-wrapped__scope").textContent = `${view.os}  /  ${view.profile}`;
    const count = find("[data-wrapped-count]");
    count.textContent = view.count;
    count.style.fontSize = `clamp(1rem, ${Math.min(19, 136 / view.count.length)}cqi, 4.5rem)`;
    find(".sqlite-wrapped__caption").textContent = `${view.files} found${running ? " so far" : ""}`;
    const track = find(".sqlite-wrapped__track");
    track.hidden = view.share === null;
    track.firstElementChild.style.width = `${view.share * 100}%`;
    const legend = find(".sqlite-wrapped__legend");
    legend.firstElementChild.textContent = `${view.without} without extension`;
    legend.lastElementChild.textContent = `${view.withExtension} with extension`;
    const stats = find("dl");
    for (const [i, [name, value]] of view.stats.entries()) {
      if (!stats.children[2 * i]) stats.append(document.createElement("dt"), document.createElement("dd"));
      stats.children[2 * i].textContent = name;
      stats.children[2 * i + 1].textContent = value;
    }
    while (stats.children.length > view.stats.length * 2) stats.lastElementChild.remove();
    find(".sqlite-wrapped__coverage").textContent = view.coverage ? `Limited coverage · ${view.coverage}` : "";
    note.textContent = running ? "The shareable card will be ready when the scan finishes." : privacy;
    if (text) {
      const available = drawCard(canvas, view);
      canvas.hidden = !available;
      find('[data-wrapped-action="copy-image"]').hidden = !available;
      find('[data-wrapped-action="save-png"]').hidden = !available;
      if (!available) feedback.textContent = "PNG preview unavailable. You can still copy text.";
    }
  }

  update(null);
  return {
    update,
    destroy() {
      revision += 1;
      share.removeEventListener("click", onClick);
      panel.remove();
    },
  };
}
