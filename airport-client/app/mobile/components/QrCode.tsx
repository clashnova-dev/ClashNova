// `QrImageView` with its defaults on white: 10 of padding inside its size, square modules whose side
// is rounded to half a point, centered in what is left.
import { Image } from "nsh";
import { qrModules } from "../core/index.ts";

function svg(data: string, size: number): string {
  const rows = qrModules(data);
  const inner = size - 20;
  const side = Math.round((inner / rows.length) * 2) / 2;
  const start = 10 + (inner - side * rows.length) / 2;
  let path = "";
  for (const [row, modules] of rows.entries()) {
    for (let column = 0; column < modules.length; column++) {
      if (modules[column] !== "1") continue;
      path += `M${start + column * side} ${start + row * side}h${side}v${side}h-${side}z`;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
  );
}

export function QrCode(props: { data: string; size: number; label: string }) {
  return (
    <Image
      src={`data:image/svg+xml,${encodeURIComponent(svg(props.data, props.size))}`}
      accessibilityLabel={props.label}
      style={{ width: props.size, height: props.size }}
    />
  );
}
