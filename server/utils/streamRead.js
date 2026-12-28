const { errorResponse, successResponse } = require("./errors");

// Closing the HTTP stream cancels only this request's reader, including during a blocking SQLite call.
async function streamRead(res, run, { stream = true } = {}) {
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  function send(message) {
    if (res.destroyed) return;
    if (!res.headersSent) res.set({ "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    res.write(JSON.stringify(message) + "\n");
  }
  try {
    const data = await run(controller.signal, stream ? send : null);
    if (res.destroyed) return;
    if (!stream) return res.json(successResponse({ data }));
    send(successResponse({ data, readOnly: true }));
  } catch (error) {
    if (res.destroyed) return;
    if (!res.headersSent) throw error;
    send(errorResponse(error));
  }
  res.end();
}

module.exports = { streamRead };
