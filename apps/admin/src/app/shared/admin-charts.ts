import { BarChart, LineChart, PieChart } from 'echarts/charts';
import {
  AriaComponent,
  BrushComponent,
  GridComponent,
  LegendComponent,
  ToolboxComponent,
  TooltipComponent,
} from 'echarts/components';
import { use } from 'echarts/core';
import { LabelLayout, LegacyGridContainLabel } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';

use([
  CanvasRenderer,
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  LegacyGridContainLabel,
  LabelLayout,
  LegendComponent,
  TooltipComponent,
  AriaComponent,
  BrushComponent,
  ToolboxComponent,
]);

export { color, init } from 'echarts/core';
