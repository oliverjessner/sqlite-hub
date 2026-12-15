const path = require("node:path");
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { createChartImagesRouter } = require("./chartImages");

const PACKAGE_ROOT = path.resolve(__dirname, "../..");
const FRONTEND_ROOT = path.join(PACKAGE_ROOT, "frontend");
const VENDOR_PACKAGES = ["cytoscape", "cytoscape-elk", "elkjs", "echarts", "material-symbols", "marked"];

function registerFrontendRoutes(app, { appStateStore, chartImageService }) {
  // auth: public favicon asset, which exposes no application data.
  const faviconRateLimiter = rateLimit({ windowMs: 60 * 1000, max: 60 });
  app.get("/favicon.ico", faviconRateLimiter, (req, res) => {
    res.sendFile("assets/images/logo.webp", { root: FRONTEND_ROOT });
  });

  // auth: public SPA entrypoint for the local UI and direct browser reloads.
  app.get(["/", "/index.html"], (req, res) => {
    res.sendFile("index.html", { root: FRONTEND_ROOT });
  });

  for (const name of VENDOR_PACKAGES) {
    app.use(`/vendor/${name}`, express.static(path.join(PACKAGE_ROOT, "node_modules", name)));
  }

  app.use(createChartImagesRouter({ chartImageService }));
  app.use(express.static(FRONTEND_ROOT));
  app.use("/db_logos", express.static(appStateStore.logoDirectory));
}

module.exports = { registerFrontendRoutes };
