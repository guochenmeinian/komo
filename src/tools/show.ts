/**
 * 把结果直接放进对话：一个文件（图片、表格、PDF……）或者一张图表。
 * 工具只核对东西能不能显示；画是界面的事（web/render.js），它从会话里存着的调用参数画，重开会话还在。
 */
import { realpathSync, statSync } from "node:fs";
import { relative } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ToolDef } from "./tool.js";
import { workspacePath } from "./workspace.js";

const MAX_LABELS = 200, MAX_SERIES = 6;

export interface ChartSpec { type: "line" | "bar" | "bar-horizontal"; title: string; labels: string[]; series: { name: string; values: (number | null)[] }[]; unit?: string }

/** 画不出来、画出来会误导的就退回去，让模型改 */
export function checkChart({ type, labels, series }: ChartSpec) {
  if (!labels.length || labels.length > MAX_LABELS) throw new Error(`labels must have 1 to ${MAX_LABELS} entries; aggregate first`);
  if (!series.length || series.length > MAX_SERIES) throw new Error(`series must have 1 to ${MAX_SERIES} entries; combine the small ones into "other"`);
  if (type === "bar-horizontal" && (series.length > 1 || labels.length > 20)) throw new Error("bar-horizontal takes one series and at most 20 labels");
  if (type === "line" && labels.length < 2) throw new Error("a line needs at least 2 points");
  for (const s of series) {
    if (s.values.length !== labels.length) throw new Error(`series "${s.name}" has ${s.values.length} values for ${labels.length} labels`);
    if (!s.values.some((v) => v !== null)) throw new Error(`series "${s.name}" has no values`);
  }
}

export function showTools({ cwd, dataDir }: { cwd: () => string; dataDir: string }): ToolDef[] {
  return [
    defineTool({
      name: "show_file", risk: "read",
      description: "Show a finished file in this chat, so the person sees it without opening a folder: images are drawn, csv and tsv become a table, pdf and Office files get a card that opens them. Call it for a file a script or command made, or one they asked to see. Not needed for every file you write or edit.",
      parameters: Type.Object({
        path: Type.String({ description: "The file's path, inside the working folder" }),
        caption: Type.Optional(Type.String({ description: "A few plain words about what it is" })),
      }),
      run: ({ path }) => {
        const full = workspacePath({ cwd: cwd(), dataDir }, path);
        const rel = relative(realpathSync(cwd()), realpathSync(full));
        if (!rel || rel.startsWith("..") || rel.split("/").some((p) => p.startsWith("."))) throw new Error("only files inside the working folder can be shown; copy it there first");
        if (!statSync(full).isFile()) throw new Error("not a file");
        return `Shown in the chat: ${rel}. Do not repeat its contents.`;
      },
    }),
    defineTool({
      name: "show_chart", risk: "read",
      description: "Draw a chart in this chat. Use it when the shape of the numbers is the point: a trend over time (line), a comparison across items (bar), a ranking with long names (bar-horizontal, one series). One or two numbers, or exact values to look up, go in a sentence or a Markdown table instead. Never put two different units in one chart. Only chart numbers you were given or computed with a tool.",
      parameters: Type.Object({
        type: Type.Union([Type.Literal("line"), Type.Literal("bar"), Type.Literal("bar-horizontal")]),
        title: Type.String({ description: "What it shows, in the person's language" }),
        labels: Type.Array(Type.String(), { description: "The x axis: dates in order, or item names" }),
        series: Type.Array(Type.Object({
          name: Type.String(),
          values: Type.Array(Type.Union([Type.Number(), Type.Null()]), { description: "One per label; null where there is no data" }),
        })),
        unit: Type.Optional(Type.String({ description: "Such as % or 元" })),
      }),
      run: (args) => { checkChart(args as ChartSpec); return "Chart shown in the chat. Say what it means in a sentence or two; do not list the numbers again."; },
    }),
  ];
}
