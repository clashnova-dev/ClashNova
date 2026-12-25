// Writes the icons the desktop UI uses as SVG files for NSH's <Image>: the Lucide glyphs, and
// the coloured file-type icons of the LAN page.
// Run from airport-client so the icon sets the Vue UI draws from resolve.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const out = resolve(root, "app/src/icons");
mkdirSync(out, { recursive: true });

// Navigation glyphs are drawn thinner, matching SidebarNav.vue (stroke-width 1.75).
const nav = ["house", "layers", "rss", "network", "scroll-text", "radar", "share-2", "settings"];
const plain = [
  "activity",
  "app-window",
  "arrow-down",
  "arrow-down-wide-narrow",
  "arrow-left",
  "arrow-right",
  "arrow-up",
  "arrow-up-right",
  "ban",
  "braces",
  "case-sensitive",
  "check",
  "chevron-down",
  "chevron-left",
  "chevron-right",
  "chevrons-down",
  "chevrons-left",
  "chevrons-right",
  "circle-check",
  "circle-exclamation-point",
  "circle-question-mark",
  "clipboard-paste",
  "copy",
  "crosshair",
  "download",
  "external-link",
  "eye",
  "eye-off",
  "file",
  "files",
  "folder-open",
  "gauge",
  "globe",
  "inbox",
  "grip-vertical",
  "info",
  "laptop",
  "link",
  "link-2",
  "loader-circle",
  "maximize-2",
  "message-square",
  "minimize-2",
  "minus",
  "monitor",
  "moon",
  "network",
  "paperclip",
  "pause",
  "pencil",
  "play",
  "plus",
  "power",
  "qr-code",
  "radio",
  "refresh-cw",
  "regex",
  "route",
  "search",
  "server",
  "settings",
  "shield",
  "shield-check",
  "shield-exclamation-point",
  "sliders-horizontal",
  "smartphone",
  "square",
  "sun",
  "tablet",
  "trash",
  "tv",
  "unlink",
  "whole-word",
  "wifi",
  "wrench",
  "x",
  "zap",
];

async function svg(name, stroke) {
  const file = resolve(root, `node_modules/@lucide/vue/dist/esm/icons/${name}.mjs`);
  const { __iconData } = await import(pathToFileURL(file).href);
  const body = __iconData.node
    .map(([tag, attrs]) => {
      const list = Object.entries(attrs)
        .filter(([key]) => key !== "key")
        .map(([key, value]) => `${key}="${value}"`)
        .join(" ");
      return `  <${tag} ${list}/>`;
    })
    .join("\n");
  // A concrete stroke color: <Image> recolors the glyph with its tint.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">
  <!-- Lucide (ISC) -->
${body}
</svg>
`;
}

for (const name of nav) writeFileSync(resolve(out, `nav-${name}.svg`), await svg(name, 1.75));
for (const name of plain) writeFileSync(resolve(out, `${name}.svg`), await svg(name, 2));

// The vscode-icons set FileTypeIcon.vue shows, under the same names; these keep their colours.
const fileTypes = [
  "default-file",
  "file-type-audio",
  "file-type-css",
  "file-type-csv",
  "file-type-excel",
  "file-type-go",
  "file-type-html",
  "file-type-image",
  "file-type-java",
  "file-type-js",
  "file-type-json",
  "file-type-markdown",
  "file-type-pdf2",
  "file-type-powerpoint",
  "file-type-python",
  "file-type-rust",
  "file-type-shell",
  "file-type-sql",
  "file-type-svg",
  "file-type-text",
  "file-type-typescript",
  "file-type-video",
  "file-type-word",
  "file-type-yaml",
  "file-type-zip",
];
const require = createRequire(resolve(root, "package.json"));
mkdirSync(resolve(out, "file-types"), { recursive: true });
for (const name of fileTypes) {
  const loaded = require(`@iconify-icons/vscode-icons/${name}`);
  const { width, height, body } = loaded.default ?? loaded;
  writeFileSync(
    resolve(out, "file-types", `${name}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <!-- vscode-icons (MIT) -->
  ${body}
</svg>
`
  );
}
console.log(`${nav.length + plain.length + fileTypes.length} icons`);
