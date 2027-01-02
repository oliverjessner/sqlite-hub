import {
  chartMetric,
  coerceDatetimeChartValue,
  coerceNumericChartValue,
  formatTimeOfDayAxisValue,
  formatQueryChartAxisValue,
  getAnalysisColumn,
  isWidePieChartResult,
  sortQueryChartRows,
  sortQueryChartRowsByNumericColumn,
} from "./queryCharts.js";

const CHART_PALETTE = ["#FCE300", "#2DFAFF", "#FFB4AB", "#CDC7AB", "#7DD3FC", "#86EFAC"];

function buildChartPalette(itemCount) {
  const colors = [...CHART_PALETTE];

  for (let index = colors.length; index < itemCount; index += 1) {
    const hue = Math.round(35 + (index - CHART_PALETTE.length) * 137.508) % 360;
    colors.push(`hsl(${hue}, 78%, 68%)`);
  }

  return colors;
}

function buildCommonOption() {
  return {
    animationDuration: 220,
    backgroundColor: "transparent",
    color: CHART_PALETTE,
    textStyle: {
      color: "#e5e2e1",
      fontFamily: "Inter, sans-serif",
    },
    tooltip: {
      backgroundColor: "#201f1f",
      borderColor: "rgba(252, 227, 0, 0.14)",
      textStyle: {
        color: "#e5e2e1",
      },
    },
    grid: {
      left: 48,
      right: 24,
      top: 36,
      bottom: 48,
      containLabel: true,
    },
  };
}

function buildAxisLabel(color = "#cdc7ab") {
  return {
    color,
    fontFamily: "Roboto Mono, monospace",
    fontSize: 11,
  };
}

function buildLineLabelConfig(enabled) {
  return enabled
    ? {
        show: true,
        color: "#e5e2e1",
        fontFamily: "Roboto Mono, monospace",
        fontSize: 10,
      }
    : { show: false };
}

// Number duplicates in query order, before any chart-specific sorting.
function categoryLabels(rows, column) {
  const names = rows.map(row => formatQueryChartAxisValue(row[column]));
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);

  const next = new Map();
  return names.map(name => {
    if (counts.get(name) === 1) return name;
    let index = (next.get(name) ?? 0) + 1;
    while (counts.has(`${name} · ${index}`)) index++;
    next.set(name, index);
    return `${name} · ${index}`;
  });
}

function buildCategoryChartOption({ config }, rows, series) {
  const labels = categoryLabels(rows, config.x_column);
  const points = rows.map((row, i) => ({
    x: row[config.x_column],
    y: coerceNumericChartValue(row[config.y_column]),
    label: labels[i],
  }));
  const isBar = series.type === "bar";
  const sorted = isBar && config.sort_by === "y"
    ? sortQueryChartRowsByNumericColumn(points, "y", config.sort_direction)
    : sortQueryChartRows(points, "x", config.sort_direction);
  const { label, unit } = chartMetric(config.y_column);
  const axisLabel = { ...buildAxisLabel(), fontSize: 12, hideOverlap: true };

  return {
    ...buildCommonOption(),
    media: [
      {
        query: { maxWidth: 560 },
        option: { xAxis: { axisLabel: { formatter: value => value.replace(/ · (\d+)$/, "\n· $1") } } },
      },
      // ECharts merges media options on resize. Restore single-line labels when space returns.
      { option: { xAxis: { axisLabel: { formatter: "{value}" } } } },
    ],
    grid: { left: 10, right: 12, top: config.show_legend ? 44 : 24, bottom: 12, containLabel: true },
    legend: {
      show: Boolean(config.show_legend),
      top: 0,
      textStyle: { color: "#cdc7ab" },
    },
    xAxis: {
      type: "category",
      data: sorted.map(point => point.label),
      axisLabel: { ...axisLabel, margin: 14, lineHeight: 15 },
      axisLine: {
        show: true,
        onZero: true,
        lineStyle: isBar ? { color: "#b5b5b5", width: 1.5 } : { color: "rgba(205, 199, 171, 0.28)" },
      },
    },
    yAxis: {
      type: "value",
      axisLabel: {
        ...axisLabel,
        formatter: unit ? `{value}${unit === "%" ? "" : " "}${unit}` : "{value}",
      },
      splitLine: { lineStyle: { color: "rgba(205, 199, 171, 0.12)" } },
    },
    series: [
      {
        ...series,
        name: label,
        label: buildLineLabelConfig(config.show_labels),
        data: sorted.map(point => point.y),
      },
    ],
  };
}

export function buildBarChartOption(chart, rows) {
  return buildCategoryChartOption(chart, rows, {
    type: "bar",
    emphasis: { focus: "series" },
  });
}

export function buildLineChartOption(chart, rows) {
  return buildCategoryChartOption(chart, rows, {
    type: "line",
    smooth: chart.config.smooth,
    showSymbol: rows.length < 60,
    symbolSize: 8,
    lineStyle: { width: 3 },
  });
}

export function buildPieChartOption(chart, rows, analysis) {
  const wide = isWidePieChartResult(analysis);
  const labels = wide ? null : categoryLabels(rows, chart.config.label_column);
  const data = wide
    ? (analysis.numberColumns ?? []).map((column) => ({
        name: column.name,
        value: coerceNumericChartValue(rows[0]?.[column.name]) ?? 0,
      }))
    : rows.map((row, i) => ({
        name: labels[i],
        value: coerceNumericChartValue(row[chart.config.value_column]) ?? 0,
      }));

  return {
    ...buildCommonOption(),
    color: buildChartPalette(data.length),
    legend: {
      show: chart.config.show_legend,
      orient: "vertical",
      right: 0,
      top: "middle",
      textStyle: { color: "#cdc7ab" },
    },
    series: [
      {
        name: chart.name,
        type: "pie",
        radius: chart.config.donut ? ["42%", "70%"] : "70%",
        center: chart.config.show_legend ? ["36%", "50%"] : ["50%", "50%"],
        label: {
          show: chart.config.show_labels,
          color: "#e5e2e1",
          formatter: "{b}: {c}",
          fontSize: 11,
        },
        data,
      },
    ],
  };
}

function resolveScatterAxisType(column) {
  if (column?.type === "datetime") {
    return column.datetimeKind === "time" ? "time-of-day" : "time";
  }

  return "value";
}

function buildScatterAxisConfig(column, columnName) {
  const axisType = resolveScatterAxisType(column);
  const baseConfig = {
    axisLabel: buildAxisLabel(),
    splitLine: { lineStyle: { color: "rgba(205, 199, 171, 0.12)" } },
    name: columnName,
    nameTextStyle: buildAxisLabel("#FCE300"),
  };

  if (axisType === "time") {
    return {
      ...baseConfig,
      type: "time",
    };
  }

  if (axisType === "time-of-day") {
    return {
      ...baseConfig,
      type: "value",
      axisLabel: {
        ...buildAxisLabel(),
        formatter: (value) => formatTimeOfDayAxisValue(value),
      },
    };
  }

  return {
    ...baseConfig,
    type: "value",
  };
}

function coerceScatterAxisValue(value, axisType) {
  if (axisType === "time" || axisType === "time-of-day") {
    return coerceDatetimeChartValue(value);
  }

  return coerceNumericChartValue(value);
}

function buildScatterSeries(chart, rows, analysis) {
  const groups = new Map();
  const xColumn = getAnalysisColumn(analysis, chart.config.x_column);
  const yColumn = getAnalysisColumn(analysis, chart.config.y_column);
  const xAxisType = resolveScatterAxisType(xColumn);
  const yAxisType = resolveScatterAxisType(yColumn);
  const sizeValues = rows
    .map((row) => coerceNumericChartValue(row[chart.config.size_column]))
    .filter((value) => value !== null);
  const minSize = sizeValues.length ? Math.min(...sizeValues) : 0;
  const maxSize = sizeValues.length ? Math.max(...sizeValues) : 0;

  function resolveSymbolSize(sizeValue) {
    if (sizeValue === null || sizeValue === undefined) {
      return 14;
    }

    if (maxSize <= minSize) {
      return 20;
    }

    return 10 + ((sizeValue - minSize) / (maxSize - minSize)) * 24;
  }

  rows.forEach((row) => {
    const seriesName = chart.config.series_column
      ? formatQueryChartAxisValue(row[chart.config.series_column])
      : chart.name;
    const x = coerceScatterAxisValue(row[chart.config.x_column], xAxisType);
    const y = coerceScatterAxisValue(row[chart.config.y_column], yAxisType);

    if (x === null || y === null) {
      return;
    }

    const point = {
      value: [
        x,
        y,
        chart.config.size_column ? coerceNumericChartValue(row[chart.config.size_column]) : null,
      ],
      symbolSize: resolveSymbolSize(
        chart.config.size_column ? coerceNumericChartValue(row[chart.config.size_column]) : null
      ),
    };

    if (!groups.has(seriesName)) {
      groups.set(seriesName, []);
    }

    groups.get(seriesName).push(point);
  });

  return Array.from(groups.entries()).map(([seriesName, data]) => ({
    name: seriesName,
    type: "scatter",
    data,
    symbolSize(value, params) {
      return params?.data?.symbolSize ?? resolveSymbolSize(value?.[2] ?? null);
    },
  }));
}

export function buildScatterChartOption(chart, rows, analysis = null) {
  const xColumn = getAnalysisColumn(analysis, chart.config.x_column);
  const yColumn = getAnalysisColumn(analysis, chart.config.y_column);

  return {
    ...buildCommonOption(),
    legend: {
      show: chart.config.show_legend,
      textStyle: { color: "#cdc7ab" },
    },
    xAxis: buildScatterAxisConfig(xColumn, chart.config.x_column),
    yAxis: buildScatterAxisConfig(yColumn, chart.config.y_column),
    series: buildScatterSeries(chart, rows, analysis),
  };
}
