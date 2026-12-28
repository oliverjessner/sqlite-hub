import {
  buildBarChartOption,
  buildLineChartOption,
  buildPieChartOption,
  buildScatterChartOption,
} from "../lib/queryChartOptions.js";
import { analyzeQueryChartResult, validateQueryChartConfig } from "../lib/queryCharts.js";
import { loadECharts } from "../lib/featureLibraries.js";
import { publishQueryHistoryChartPng } from "../api.js";

const chartInstances = new Map();
const chartHosts = new Map();
const resizeObservers = new Map();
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
  const instance = chartInstances.get(chartId);

  if (instance) {
    instance.dispose();
    chartInstances.delete(chartId);
  }

  chartHosts.delete(chartId);

  const observer = resizeObservers.get(chartId);

  if (observer) {
    observer.disconnect();
    resizeObservers.delete(chartId);
  }
}

function buildChartPngDataUrl(instance) {
  return instance.getDataURL({
    type: "png",
    pixelRatio: 2,
    backgroundColor: "#131313",
  });
}

function scheduleChartPngPublication(chartId, instance, host) {
  let published = false;
  let publishing = false;
  let attempts = 0;

  const publish = async () => {
    if (published || publishing || !host.isConnected || chartInstances.get(chartId) !== instance) {
      return;
    }

    publishing = true;
    attempts += 1;

    try {
      const response = await publishQueryHistoryChartPng(chartId, buildChartPngDataUrl(instance));
      const publicUrl = response?.data?.url;

      published = true;

      if (publicUrl && host.isConnected && chartInstances.get(chartId) === instance) {
        host.dataset.chartPublicUrl = publicUrl;
      }
    } catch (error) {
      console.warn(`Failed to publish chart ${chartId} as PNG.`, error);

      if (attempts < 3 && chartInstances.get(chartId) === instance) {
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
  chartInstances.set(chartId, instance);
  chartHosts.set(chartId, host);
  scheduleChartPngPublication(chartId, instance, host);
  instance.setOption(buildOption(chart, result.rows ?? [], analysis), true);

  const resizeObserver = new ResizeObserver(() => instance.resize());
  resizeObserver.observe(host);
  resizeObservers.set(chartId, resizeObserver);

  if (exportButton) {
    exportButton.disabled = false;
  }
}

export function teardownQueryChartRenderer() {
  mountVersion += 1;
  Array.from(chartInstances.keys()).forEach((chartId) => disposeChart(chartId));
}

export function mountQueryChartRenderer(state) {
  const version = ++mountVersion;
  const charts = state.charts.detail?.charts ?? [];
  const result = state.charts.result;

  const activeChartIds = new Set(charts.map((chart) => String(chart.id)));

  Array.from(chartInstances.keys()).forEach((chartId) => {
    const host = chartHosts.get(chartId);

    if (!activeChartIds.has(chartId) || !(host instanceof HTMLElement) || !host.isConnected) {
      disposeChart(chartId);
    }
  });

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
    const existingInstance = chartInstances.get(chartId);
    const existingHost = chartHosts.get(chartId);

    if (existingInstance && existingHost === host) {
      existingInstance.resize();
      return;
    }

    if (existingInstance) {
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
  const instance = chartInstances.get(String(chartId));
  const chartNode = chartHosts.get(String(chartId));

  if (!instance || !chartNode?.isConnected) {
    return false;
  }

  const link = document.createElement("a");
  const fileName = chartNode.dataset.chartExportName ?? `chart-${chartId}`;

  link.href = buildChartPngDataUrl(instance);
  link.download = `${fileName}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  return true;
}
