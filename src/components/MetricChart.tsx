import type { ChartValue } from "@tanstack/charts";
import { Chart } from "@tanstack/charts/react";
import type { ChartProps } from "@tanstack/charts/react";

// The React chart host writes an inline 320px height unless `style` sets one,
// so a class cannot size it. This is the one place that passes the receiver's
// chart height inline.
const chartHeight = { height: "var(--metric-chart-height)" };

export function MetricChart<
  TDatum,
  TXValue extends ChartValue,
  TYValue extends ChartValue,
>(props: Omit<ChartProps<TDatum, TXValue, TYValue>, "className" | "style">) {
  return <Chart {...props} style={chartHeight} />;
}
