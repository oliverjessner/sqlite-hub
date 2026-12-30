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

const fractions = [[1, 10], [1, 5], [1, 4], [1, 3], [1, 2], [2, 3], [3, 4], [4, 5], [9, 10]];
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

export function extensionDiscovery(total, without) {
  if (!total) return "";
  if (total === 1) return without ? "It had no file extension." : "It had a file extension.";
  if (!without) return "All of them had a file extension.";
  if (without === total) return "None of them had a file extension.";

  const share = without / total;
  const ending = " had no file extension.";
  for (const [part, whole] of fractions) {
    const exact = total % whole === 0 && without === total / whole * part;
    const difference = share - part / whole;
    // Keep small samples literal and approximate only within half a percentage point.
    if (!exact && (total < 20 || Math.abs(difference) > 0.005 + Number.EPSILON)) continue;
    const fraction = whole === 2 ? "half of them" : `${part} in ${whole}`;
    if (exact) return (whole === 2 ? "Half of them" : fraction) + ending;
    // Use "About" for tiny differences such as 33.33% vs one third.
    const prefix = difference < -0.0005 ? "Nearly " : "About ";
    return prefix + fraction + ending;
  }
  if (total < 20) return `${without} out of ${total}${ending}`;
  // Avoid rounding a nonempty group to 0% or 100%.
  if (share < 0.001) return formatNumber(without) + ending;
  if (share > 0.999) return `All but ${formatNumber(total - without)}${ending}`;
  return percent.format(share) + ending;
}

// Only known labels and validated numbers can reach the share surface.
export function wrappedSummary(result) {
  if (result?.schemaVersion !== 1 || !platforms.has(result.platform) || !profiles.has(result.profile)) return null;
  const { databaseCount, totalSizeBytes, largestDatabaseBytes, extensionlessCount,
    estimatedAppCount = null, scannedFileCount, inaccessibleCount } = result;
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
  const total = formatBytes(totalSizeBytes);
  const largest = formatBytes(largestDatabaseBytes);
  const stats = [["Total size", total], ["Largest file", largest]];
  if (estimatedAppCount !== null) stats.push(["Estimated apps", formatNumber(estimatedAppCount)]);

  const extension = databaseCount === 0 ? ""
    : databaseCount === 1 ? (extensionlessCount ? " It had no file extension." : " It had a file extension.")
    : ` ${without} had no file extension.`;
  const limitation = coverage ? ` The scan had limited coverage (${coverage}).` : "";
  const text = result.status === "completed"
    ? `SQLite Hub found ${count} ${files} ${scope}.${extension}${limitation} How many are on yours?` : null;

  const share = databaseCount ? extensionlessCount / databaseCount : null;
  const location = coverage ? "found in a partial scan" : !databaseCount ? "found in this scan"
    : result.profile === "default" ? "on my machine" : "in the folders I scanned";
  const sizes = !databaseCount ? "" : databaseCount === 1 ? `It was ${total}.`
    : `${total} in total. The largest one was ${largest}.`;
  return {
    count, files, stats, coverage, text, os, profile: profiles.get(result.profile),
    withExtension: formatNumber(databaseCount - extensionlessCount), without,
    share,
    card: text ? {
      count, share, caption: `${files} ${location}.`, sizes, discovery: extensionDiscovery(databaseCount, extensionlessCount),
    } : null,
    scanned: `${formatNumber(scannedFileCount)} ${scannedFileCount === 1 ? "file" : "files"} scanned`,
  };
}

// Preview, clipboard and download all use this one local canvas.
function drawCard(canvas, view) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const styles = getComputedStyle(canvas);
  const body = styles.getPropertyValue("--font-family-body").trim() || "system-ui, sans-serif";
  const mono = styles.getPropertyValue("--font-family-mono").trim() || "ui-monospace, monospace";
  const yellow = "#FCE300", white = "#F6F5F2", gray = "#B5B5B5";
  const left = 56, width = canvas.width - 2 * left;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  function line(text, baseline, size, weight, color, { family = body, tracking = 0, top = 0, bottom = canvas.height } = {}) {
    if (!text) return;
    // Fit the painted glyphs, including the comma, without stretching or squeezing the type.
    let metrics;
    while (true) {
      ctx.font = `${weight} ${size}px ${family}`;
      ctx.letterSpacing = `${tracking * size}px`;
      metrics = ctx.measureText(text);
      const inkWidth = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight;
      const inkHeight = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
      const scale = Math.min(width / inkWidth, (bottom - top) / inkHeight);
      if (scale >= 1 || size <= 1) break;
      size = Math.max(1, Math.floor(size * scale));
    }
    const y = Math.max(top + metrics.actualBoundingBoxAscent, Math.min(baseline, bottom - metrics.actualBoundingBoxDescent));
    ctx.fillStyle = color;
    ctx.fillText(text, left + metrics.actualBoundingBoxLeft, y);
  }

  ctx.fillStyle = "#131313";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  line("My SQLite Wrapped", 70, 32, 550, white);
  line(view.count, 275, 234, 900, yellow, { tracking: -0.04, top: 94, bottom: 295 });
  line(view.caption, 345, 46, 550, white);
  line(view.sizes, 397, 30, 400, gray);
  line(view.discovery, 480, 38, 600, white);
  if (view.share !== null) {
    ctx.fillStyle = "#383838";
    ctx.fillRect(left, 505, width, 14);
    ctx.fillStyle = yellow;
    ctx.fillRect(left, 505, width * view.share, 14);
  }
  line("SQLite Hub  /  oliverjessner.at/sqlite-hub", 590, 22, 400, gray, { family: mono });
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
      if (isCurrent()) feedback.textContent = "Could not export. Try again.";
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
    find(".sqlite-wrapped__intro").hidden = result != null;
    find(".sqlite-wrapped__summary").hidden = !view || (!running && !text);
    share.hidden = !text;
    note.hidden = result == null || Boolean(text);
    if (!view || (!running && !text)) {
      note.textContent = result == null ? "" : messages.get(status) ?? "No shareable result is available.";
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
    note.textContent = running ? "The shareable card will be ready when the scan finishes." : "";
    if (text) {
      const available = drawCard(canvas, view.card);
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
