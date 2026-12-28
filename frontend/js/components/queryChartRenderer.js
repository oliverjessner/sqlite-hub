import {
  buildBarChartOption,
  buildLineChartOption,
  buildPieChartOption,
  buildScatterChartOption,
} from "../lib/queryChartOptions.js";
import { analyzeQueryChartResult, chartPartialDataLabel, validateQueryChartConfig } from "../lib/queryCharts.js";
import { loadECharts } from "../lib/featureLibraries.js";
import { publishQueryHistoryChartPng } from "../api.js";

const renderedCharts = new Map();
let mountVersion = 0;

function showChartStatus({ host, exportButton }, retry) {
  if (exportButton) {
    exportButton.disabled = true;
  }

  const status = document.createElement("div");
  status.className = "query-chart-surface-state flex items-center justify-center gap-2 text-sm";
  status.setAttribute("role", retry ? "alert" : "status");

  if (retry) {
    status.dataset.chartLoadError = "";
    status.textContent = "Could not load the chart.";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "standard-button";
    button.dataset.retryChartLoad = "";
    button.textContent = "Retry";
    button.addEventListener("click", retry, { once: true });
    status.append(button);
  } else {
    status.dataset.chartLoading = "";
    status.textContent = "Loading chart…";
  }

  host.replaceChildren(status);
}

function getOptionBuilder(chartType) {
  if (chartType === "bar") {
    return buildBarChartOption;
  }

  if (chartType === "line") {
    return buildLineChartOption;
  }

  if (chartType === "pie") {
    return buildPieChartOption;
  }

  if (chartType === "scatter") {
    return buildScatterChartOption;
  }

  return null;
}

function disposeChart(chartId) {
  const rendered = renderedCharts.get(chartId);
  if (!rendered) return;
  renderedCharts.delete(chartId);
  rendered.resizeObserver.disconnect();
  rendered.instance.dispose();
}

function buildChartPngDataUrl({ instance, partialDataLabel }) {
  const options = { pixelRatio: 2, backgroundColor: "#131313" };
  if (!partialDataLabel) return instance.getDataURL({ ...options, type: "png" });

  // Extend the image so the warning never covers axes, legends or data points.
  const chart = instance.renderToCanvas(options);
  const canvas = document.createElement("canvas");
  const footerHeight = 32 * options.pixelRatio;
  canvas.width = chart.width;
  canvas.height = chart.height + footerHeight;
  const context = canvas.getContext("2d");
  context.drawImage(chart, 0, 0);
  context.fillStyle = "#fce300";
  context.fillRect(0, chart.height, canvas.width, footerHeight);
  context.fillStyle = "#131313";
  context.font = `bold ${13 * options.pixelRatio}px sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(partialDataLabel, canvas.width / 2, chart.height + footerHeight / 2, canvas.width * 0.95);
  return canvas.toDataURL("image/png");
}

function scheduleChartPngPublication(chartId, rendered) {
  const { instance, host } = rendered;
  const isCurrent = () => host.isConnected && renderedCharts.get(chartId) === rendered;
  let published = false;
  let publishing = false;
  let attempts = 0;

  const publish = async () => {
    if (published || publishing || !isCurrent()) {
      return;
    }

    publishing = true;
    attempts += 1;

    try {
      const response = await publishQueryHistoryChartPng(chartId, buildChartPngDataUrl(rendered));
      const publicUrl = response?.data?.url;

      published = true;

      if (publicUrl && isCurrent()) {
        host.dataset.chartPublicUrl = publicUrl;
      }
    } catch (error) {
      console.warn(`Failed to publish chart ${chartId} as PNG.`, error);

      if (attempts < 3 && isCurrent()) {
        window.setTimeout(publish, attempts * 1000);
      }
    } finally {
      publishing = false;
    }
  };

  instance.on("finished", publish);
  window.setTimeout(publish, 350);
}

function renderChart(runtime, { chartId, chart, host, exportButton, buildOption }, result, analysis) {
  host.replaceChildren();
  const instance = runtime.init(host);
  const resizeObserver = new ResizeObserver(() => instance.resize());
  const rendered = { instance, host, resizeObserver, partialDataLabel: chartPartialDataLabel(result) };
  renderedCharts.set(chartId, rendered);
  scheduleChartPngPublication(chartId, rendered);
  instance.setOption(buildOption(chart, result.rows ?? [], analysis), true);
  resizeObserver.observe(host);

  if (exportButton) {
    exportButton.disabled = false;
  }
}

export function teardownQueryChartRenderer() {
  mountVersion += 1;
  for (const chartId of renderedCharts.keys()) disposeChart(chartId);
}

export function mountQueryChartRenderer(state) {
  const version = ++mountVersion;
  const charts = state.charts.detail?.charts ?? [];
  const result = state.charts.result;

  const activeChartIds = new Set(charts.map((chart) => String(chart.id)));

  for (const [chartId, { host }] of renderedCharts) {
    if (!activeChartIds.has(chartId) || !host.isConnected) {
      disposeChart(chartId);
    }
  }

  if (!result || !charts.length) {
    return;
  }

  const targets = [];
  const analysis = analyzeQueryChartResult(result);

  charts.forEach((chart) => {
    const host = document.querySelector(`[data-query-chart-id="${CSS.escape(String(chart.id))}"]`);

    if (!(host instanceof HTMLElement)) {
      return;
    }

    const validation = validateQueryChartConfig(chart.chartType, chart.config, analysis);

    if (!validation.valid) {
      return;
    }

    const buildOption = getOptionBuilder(chart.chartType);

    if (!buildOption) {
      return;
    }

    const chartId = String(chart.id);
    const existing = renderedCharts.get(chartId);

    if (existing?.host === host) {
      existing.instance.resize();
      return;
    }

    if (existing) {
      disposeChart(chartId);
    }

    const exportButton = host.closest(".query-chart-card")
      ?.querySelector('[data-action="export-query-chart-png"]');
    targets.push({ chartId, chart, host, exportButton, buildOption });
  });

  if (!targets.length) {
    return;
  }

  // The library request can outlive a route change or a replacement set of charts.
  const isCurrent = ({ host }) => version === mountVersion && host.isConnected;
  const retry = () => {
    if (targets.some(isCurrent)) {
      mountQueryChartRenderer(state);
    }
  };

  const render = (runtime) => {
    targets.filter(isCurrent).forEach((target) => {
      try {
        renderChart(runtime, target, result, analysis);
      } catch (error) {
        disposeChart(target.chartId);
        showChartStatus(target, retry);
        console.warn(`Failed to render chart ${target.chartId}.`, error);
      }
    });
  };

  if (typeof globalThis.echarts?.init === "function") {
    render(globalThis.echarts);
    return;
  }

  targets.forEach((target) => showChartStatus(target));
  loadECharts().then(render, () => {
    targets.filter(isCurrent).forEach((target) => showChartStatus(target, retry));
  });
}

export function exportQueryChartAsPng(chartId) {
  const rendered = renderedCharts.get(String(chartId));

  if (!rendered?.host.isConnected) {
    return false;
  }

  const link = document.createElement("a");
  const fileName = rendered.host.dataset.chartExportName ?? `chart-${chartId}`;

  link.href = buildChartPngDataUrl(rendered);
  link.download = `${fileName}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  return true;
}
