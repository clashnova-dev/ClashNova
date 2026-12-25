// src/lib/quality-report.ts of the Tauri shell, drawn on an off-screen canvas. It draws the redacted
// display data it is given and nothing else: no config, subscription address or credential.
import { OffscreenCanvas, token, untracked, type CanvasRenderingContext2D } from "nsh";
import { FileDialog } from "nsh/desktop";
import { writeFile } from "fs/promises";

export type QualityReport = {
  title: string;
  subtitle: string;
  metrics: { label: string; value: string }[];
  sections: { title: string; lines: string[]; columns?: 2; note?: boolean }[];
};

const font = '-apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

function wrap(context: CanvasRenderingContext2D, text: string, width: number, size: number) {
  context.font = `${size}px ${font}`;
  const lines: string[] = [];
  let line = "";
  for (const char of text) {
    if (context.measureText(line + char).width > width) {
      lines.push(line);
      line = "";
    }
    line += char;
  }
  lines.push(line);
  return lines;
}

/** The report as a picture 800 points wide. */
export function drawQualityReport(report: QualityReport): OffscreenCanvas {
  const measure = new OffscreenCanvas(800, 1).getContext("2d");
  const subtitle = wrap(measure, report.subtitle, 736, 14);
  const blocks = report.sections.map(section => {
    const size = section.note ? 12 : 14;
    const columns = section.columns || 1;
    const rows: string[][][] = [];
    for (let i = 0; i < section.lines.length; i += columns)
      rows.push(section.lines.slice(i, i + columns).map(line => wrap(measure, line, columns === 2 ? 350 : 736, size)));
    return { ...section, size, rows };
  });
  const headerHeight = 172 + subtitle.length * 22;
  const heights = blocks.map(
    block => 58 + block.rows.reduce((height, row) => height + Math.max(...row.map(lines => lines.length)) * 22 + 4, 0)
  );
  const height = headerHeight + heights.reduce((a, b) => a + b, 0) + 32;
  const canvas = new OffscreenCanvas(800, height);
  const context = canvas.getContext("2d");
  const color = (name: Parameters<typeof token>[0]) => String(untracked(() => token(name)));
  context.fillStyle = color("background");
  context.fillRect(0, 0, 800, height);
  context.fillStyle = color("foreground");
  context.font = `600 24px ${font}`;
  context.fillText("ClashNova · " + report.title, 32, 48, 736);
  context.fillStyle = color("muted-foreground");
  context.font = `14px ${font}`;
  subtitle.forEach((line, i) => context.fillText(line, 32, 78 + i * 22));
  const metricY = 104 + subtitle.length * 22;
  report.metrics.forEach((metric, i) => {
    const x = 32 + i * 184;
    context.fillStyle = color("muted-foreground");
    context.font = `12px ${font}`;
    context.fillText(metric.label, x, metricY, 170);
    context.fillStyle = color("accent-text");
    context.font = `600 28px ${font}`;
    context.fillText(metric.value, x, metricY + 38, 170);
  });
  let y = headerHeight;
  blocks.forEach(block => {
    context.strokeStyle = color("line");
    context.beginPath();
    context.moveTo(32, y);
    context.lineTo(768, y);
    context.stroke();
    context.fillStyle = color("foreground");
    context.font = `600 14px ${font}`;
    context.fillText(block.title, 32, y + 28, 736);
    y += 54;
    context.font = `${block.size}px ${font}`;
    context.fillStyle = color(block.note ? "muted-foreground" : "foreground");
    block.rows.forEach(row => {
      row.forEach((lines, col) =>
        lines.forEach((line, index) => context.fillText(line, 32 + col * 380, y + index * 22))
      );
      y += Math.max(...row.map(lines => lines.length)) * 22 + 4;
    });
    y += 4;
  });
  return canvas;
}

/** Saves the report where the user says; `false` when they cancel. */
export async function exportQualityReport(report: QualityReport): Promise<boolean> {
  const blob = await drawQualityReport(report).convertToBlob({ scale: 2 });
  const path = await FileDialog.saveFile({
    fileName: "ClashNova-quality.png",
    filters: [{ name: "PNG", extensions: ["png"] }],
  });
  if (!path) return false;
  await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
  return true;
}
