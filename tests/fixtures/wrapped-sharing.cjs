const assert = require("node:assert/strict");
const fs = require("node:fs/promises");

async function checkPosters(page) {
  const cards = await page.evaluate(async () => {
    const { createWrappedPanel } = await import("/js/components/sqliteWrapped.js");
    const host = document.createElement("div");
    host.hidden = true;
    document.body.append(host);
    await document.fonts.ready;
    const panel = createWrappedPanel(host);
    const canvas = host.querySelector("canvas");
    const ctx = canvas.getContext("2d");
    const fillText = ctx.fillText.bind(ctx);
    const labels = [];
    // Measure the actual glyphs in Chromium without replacing the renderer or the page's canvas.
    ctx.fillText = (...args) => {
      const [text, x, y, maxWidth = Infinity] = args;
      const m = ctx.measureText(text);
      const transform = ctx.getTransform();
      const left = x - m.actualBoundingBoxLeft, right = x + m.actualBoundingBoxRight;
      const top = y - m.actualBoundingBoxAscent, bottom = y + m.actualBoundingBoxDescent;
      if (m.width > maxWidth || transform.a < transform.d) throw new Error("Compressed text: " + text);
      if (left < 0 || top < 0 || right > canvas.width || bottom > canvas.height) throw new Error("Clipped text: " + text);
      const overlap = labels.find(b => b.left < right && b.right > left && b.top < bottom && b.bottom > top);
      if (overlap) throw new Error(`Overlapping text: ${text} / ${overlap.text}`);
      labels.push({ text, left, right, top, bottom });
      fillText(...args);
    };
    const draw = overrides => {
      labels.length = 0;
      panel.update({
        schemaVersion: 1, status: "completed", platform: "darwin", profile: "default",
        databaseCount: 3137, extensionlessCount: 780, estimatedAppCount: 45, scannedFileCount: 9854321,
        totalSizeBytes: 2 ** 32, largestDatabaseBytes: 260 * 1024 ** 2, inaccessibleCount: 0, ...overrides,
      });
      if (overrides.databaseCount !== 0 && labels.some(label => label.top < 505 + 14 && label.bottom > 505)) {
        throw new Error("Text overlaps the extension bar");
      }
      return labels.map(label => label.text).join(" ").replace(/\s+/g, " ");
    };
    // Sample the bar and one background pixel on either side.
    const checkBar = (yellowWidth, track = 0x383838) => {
      const row = ctx.getImageData(55, 505, 1090, 1).data;
      const expected = [0x131313, ...Array(1088).fill(track).fill(0xfce300, 0, yellowWidth), 0x131313];
      const badPixel = expected.findIndex((color, x) => color !== (row[x * 4] << 16 | row[x * 4 + 1] << 8 | row[x * 4 + 2]));
      if (badPixel !== -1) throw new Error(`Unexpected bar pixel at x=${55 + badPixel} for width ${yellowWidth}`);
    };
    const standard = draw({});
    const preview = canvas.toDataURL();
    draw({ platform: "win32", scannedFileCount: 7654321, filePath: "/private/SENTINEL.db",
      applicationName: "SENTINEL", host: "SENTINEL", results: [{ path: "SENTINEL" }] });
    const unchanged = preview === canvas.toDataURL();
    const custom = draw({ profile: "custom", databaseCount: 3498376823, extensionlessCount: 1523246458,
      totalSizeBytes: Number.MAX_SAFE_INTEGER, scannedFileCount: 7398661234 });
    const empty = draw({ databaseCount: 0, extensionlessCount: 0, totalSizeBytes: 0, largestDatabaseBytes: 0, estimatedAppCount: null });
    checkBar(0, 0x131313);
    const one = draw({ databaseCount: 1, extensionlessCount: 1, totalSizeBytes: 260 * 1024 ** 2, estimatedAppCount: null });
    checkBar(1088);
    draw({ extensionlessCount: 0 });
    checkBar(0);
    const partial = draw({ profile: "mixed", inaccessibleCount: 45678 });
    const mixed = draw({ profile: "mixed", databaseCount: 2000, extensionlessCount: 500 });
    checkBar(272);
    panel.destroy();
    host.remove();
    return { standard, unchanged, empty, one, custom, mixed, partial };
  });
  assert.ok(cards.unchanged, "OS, scan count and private fields must not affect the PNG");
  assert.match(cards.standard, /My SQLite Wrapped.*3,137.*SQLite files on my machine\./);
  assert.match(cards.standard, /Nearly 1 in 4 had no file extension\./);
  assert.ok(cards.standard.includes("SQLite Hub / oliverjessner.at/sqlite-hub"));
  assert.match(cards.empty, /SQLite files found in this scan\./);
  assert.doesNotMatch(cards.empty, /largest|extension|in total/i);
  assert.match(cards.one, /SQLite file on my machine\..*It was 260 MB\./);
  assert.match(cards.custom, /3,498,376,823/);
  for (const poster of [cards.custom, cards.mixed]) assert.match(poster, /SQLite files in the folders I scanned\./);
  assert.match(cards.partial, /SQLite files found in a partial scan\./);
  assert.doesNotMatch(cards.partial, /45,?678|9,?854,?321|macOS|scanned/i);
}

// The fixture contains three databases, one without an extension and no known app.
async function checkWrappedSharing(page) {
  const panel = page.locator(".sqlite-wrapped");
  const action = name => panel.locator(`[data-wrapped-action="${name}"]`);
  const message = text => panel.getByRole("status").filter({ hasText: text }).waitFor({ timeout: 5000 });
  const canvas = panel.locator("canvas");
  await canvas.waitFor({ state: "visible" });
  assert.equal(await panel.locator("[data-wrapped-count]").textContent(), "3");
  assert.doesNotMatch(await panel.innerText(), /estimated apps|limited coverage/i);
  assert.equal(await panel.locator("details, .sqlite-wrapped__note:visible").count(), 0);
  const preview = await canvas.evaluate(el => el.toDataURL("image/png"));
  const bytes = Buffer.from(preview.split(",")[1], "base64");
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(bytes.readUInt32BE(16), 1200);
  assert.equal(bytes.readUInt32BE(20), 630);

  async function download(name, filename) {
    const [file] = await Promise.all([
      page.waitForEvent("download", { timeout: 5000 }),
      action(name).click(),
    ]);
    try {
      assert.equal(file.suggestedFilename(), filename);
      return await fs.readFile(await file.path());
    } finally {
      await file.delete();
    }
  }

  // Never touch the actual system clipboard.
  const restoreClipboard = await page.evaluateHandle(() => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async write([item]) {
          const image = await item.getType("image/png");
          this.image = await new Promise(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.readAsDataURL(image);
          });
        },
        async writeText(value) { this.text = value; },
      },
    });
    return () => {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else delete navigator.clipboard;
    };
  });

  try {
    await action("copy-image").click();
    await message("Image copied.");
    assert.ok(await page.evaluate(png => navigator.clipboard.image === png, preview));

    await action("copy-text").focus();
    await page.keyboard.press("Enter");
    await message("Text copied.");
    const text = await page.evaluate(() => navigator.clipboard.text);
    const device = { darwin: "Mac", win32: "Windows PC", linux: "Linux computer" }[process.platform] ?? "computer";
    assert.equal(text, `SQLite Hub found 3 SQLite files in my ${device}’s app folders. 1 had no file extension. How many are on yours?`);

    assert.deepEqual(await download("save-png", "sqlite-wrapped.png"), bytes);
    await message("PNG download started.");

    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined }); });
    assert.deepEqual(await download("copy-image", "sqlite-wrapped.png"), bytes);
    await message("Clipboard unavailable. PNG download started.");
    assert.equal((await download("copy-text", "sqlite-wrapped.txt")).toString(), text);
    await message("Clipboard unavailable. Text download started.");
  } finally {
    await restoreClipboard.evaluate(restore => restore());
    await restoreClipboard.dispose();
  }
  await checkPosters(page);
}

module.exports = { checkWrappedSharing };
