import { invoke } from "@tauri-apps/api/core";

export type QualityReport = {
  title: string;
  subtitle: string;
  metrics: { label: string; value: string }[];
  sections: { title: string; lines: string[]; columns?: 2; note?: boolean }[];
};

// It draws the redacted display data it is given and nothing else: no config, no subscription
// address and no credential is read.
export async function exportQualityReport(report: QualityReport, native: boolean): Promise<boolean> {
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("quality.exportFailed");
  const style = getComputedStyle(document.documentElement),
    font = style.fontFamily || "sans-serif";
  const color = (token: string) => style.getPropertyValue(token).trim();
  const wrap = (text: string, width: number, size: number) => {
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
  };
  const subtitle = wrap(report.subtitle, 736, 14);
  const blocks = report.sections.map(section => {
    const size = section.note ? 12 : 14,
      columns = section.columns || 1;
    const rows: string[][][] = [];
    for (let i = 0; i < section.lines.length; i += columns)
      rows.push(section.lines.slice(i, i + columns).map(line => wrap(line, columns === 2 ? 350 : 736, size)));
    return { ...section, size, rows };
  });
  const headerHeight = 172 + subtitle.length * 22;
  const heights = blocks.map(
    block => 58 + block.rows.reduce((height, row) => height + Math.max(...row.map(lines => lines.length)) * 22 + 4, 0)
  );
  canvas.width = 1600;
  canvas.height = (headerHeight + heights.reduce((a, b) => a + b, 0) + 32) * 2;
  context.scale(2, 2);
  context.fillStyle = color("--bg");
  context.fillRect(0, 0, 800, canvas.height / 2);
  context.fillStyle = color("--text");
  context.font = `600 24px ${font}`;
  context.fillText("ClashNova · " + report.title, 32, 48, 736);
  context.fillStyle = color("--muted");
  context.font = `14px ${font}`;
  subtitle.forEach((line, i) => context.fillText(line, 32, 78 + i * 22));
  const metricY = 104 + subtitle.length * 22;
  report.metrics.forEach((metric, i) => {
    const x = 32 + i * 184;
    context.fillStyle = color("--muted");
    context.font = `12px ${font}`;
    context.fillText(metric.label, x, metricY, 170);
    context.fillStyle = color("--accent-text");
    context.font = `600 28px ${font}`;
    context.fillText(metric.value, x, metricY + 38, 170);
  });
  let y = headerHeight;
  blocks.forEach(block => {
    context.strokeStyle = color("--line");
    context.beginPath();
    context.moveTo(32, y);
    context.lineTo(768, y);
    context.stroke();
    context.fillStyle = color("--text");
    context.font = `600 14px ${font}`;
    context.fillText(block.title, 32, y + 28, 736);
    y += 54;
    context.font = `${block.size}px ${font}`;
    context.fillStyle = color(block.note ? "--muted" : "--text");
    block.rows.forEach(row => {
      row.forEach((lines, col) =>
        lines.forEach((line, index) => context.fillText(line, 32 + col * 380, y + index * 22))
      );
      y += Math.max(...row.map(lines => lines.length)) * 22 + 4;
    });
    y += 4;
  });
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(value => (value ? resolve(value) : reject(new Error("quality.exportFailed"))), "image/png")
  );
  if (native)
    return invoke<boolean>("save_quality_report", { png: Array.from(new Uint8Array(await blob.arrayBuffer())) });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "ClashNova-quality.png";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
