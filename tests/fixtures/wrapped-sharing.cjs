const assert = require("node:assert/strict");
const fs = require("node:fs/promises");

// The fixture contains three databases, one without an extension and no known app.
async function checkWrappedSharing(page) {
  const panel = page.locator(".sqlite-wrapped");
  const action = name => panel.locator(`[data-wrapped-action="${name}"]`);
  const message = text => panel.getByRole("status").filter({ hasText: text }).waitFor({ timeout: 5000 });
  const canvas = panel.locator("canvas");
  await canvas.waitFor({ state: "visible" });
  assert.equal(await panel.locator("[data-wrapped-count]").textContent(), "3");
  assert.doesNotMatch(await panel.innerText(), /estimated apps|limited coverage/i);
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
    assert.equal(await page.evaluate(() => navigator.clipboard.image === document.querySelector(".sqlite-wrapped canvas").toDataURL()), true);

    await action("copy-text").focus();
    await page.keyboard.press("Enter");
    await message("Text copied.");
    const text = await page.evaluate(() => navigator.clipboard.text);
    const device = { darwin: "Mac", win32: "Windows PC", linux: "Linux computer" }[process.platform] ?? "computer";
    assert.equal(text, `SQLite Hub found 3 SQLite files in my ${device}’s app folders. 1 had no file extension. How many are on yours?`);

    await panel.locator("summary").click();
    assert.equal(await panel.locator("[data-wrapped-text]").innerText(), text);
    await panel.locator("summary").click();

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
}

module.exports = { checkWrappedSharing };
