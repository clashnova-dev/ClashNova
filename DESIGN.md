---
name: ClashNova
description: Compact, theme-aware desktop proxy controls.
colors:
  accent: "#2869e6"
  accent-text: "#245dcb"
  bg: "#ffffff"
  surface: "#f5f6fa"
  sidebar-bg: "#f9fafc"
  text: "#172033"
  strong: "#273449"
  muted: "#64748b"
  line: "#e6e9f0"
  border: "#d5dbe5"
  hover: "#f0f3f8"
  selected: "#edf3fe"
  nav-on: "#e8effd"
  selected-border: "#abc3f2"
  focus: "#2869e6"
  danger: "#bd3035"
  danger-bg: "#fdedee"
  success: "#137e52"
  success-bg: "#eaf7f0"
  warn: "#96600b"
  warn-bg: "#fff5e4"
  pill-bg: "#eef1f6"
  pill-text: "#526077"
  on-accent: "#ffffff"
  accent-dark: "#2869e6"
  accent-text-dark: "#8fb6ff"
  bg-dark: "#1b2130"
  surface-dark: "#131824"
  sidebar-bg-dark: "#171d2a"
  text-dark: "#e8edf5"
  strong-dark: "#d6dfed"
  muted-dark: "#a0adc2"
  line-dark: "#2b3445"
  border-dark: "#3c485c"
  hover-dark: "#252e3f"
  selected-dark: "#253756"
  nav-on-dark: "#253756"
  selected-border-dark: "#486b9d"
  focus-dark: "#8fb6ff"
  danger-dark: "#ff9297"
  danger-bg-dark: "#3c252e"
  success-dark: "#76d6a8"
  success-bg-dark: "#1b382e"
  warn-dark: "#e9bc70"
  warn-bg-dark: "#3b3020"
  pill-bg-dark: "#2b3445"
  pill-text-dark: "#bfcadd"
  on-accent-dark: "#ffffff"
typography:
  heading:
    fontFamily: "-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "16px"
    fontWeight: 650
    lineHeight: 1.5
  title:
    fontFamily: "-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "14px"
    fontWeight: 650
    lineHeight: 1.5
  body:
    fontFamily: "-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  navigation:
    fontFamily: "-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.5
  metric:
    fontFamily: "-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "24px"
    fontWeight: 650
    lineHeight: 1.5
  label:
    fontFamily: "-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.5
  technical:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
rounded:
  control: "6px"
  field: "8px"
  card: "12px"
  pill: "999px"
spacing:
  compact: "8px"
  page: "12px"
  card: "16px"
  hero: "24px"
components:
  button:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.strong}"
    rounded: "{rounded.field}"
    padding: "0 12px"
    height: "32px"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.field}"
    padding: "0 12px"
    height: "32px"
  search-field:
    textColor: "{colors.muted}"
    rounded: "{rounded.field}"
    height: "32px"
  nav-active:
    backgroundColor: "{colors.nav-on}"
    textColor: "{colors.accent-text}"
    height: "44px"
  panel:
    backgroundColor: "{colors.bg}"
    rounded: "{rounded.card}"
    padding: "16px"
  status-chip:
    backgroundColor: "{colors.pill-bg}"
    textColor: "{colors.pill-text}"
    rounded: "{rounded.pill}"
    padding: "5px 12px"
---

# Design System: ClashNova

## Overview

ClashNova uses a restrained desktop workspace: persistent navigation, compact controls and readable operational data. The existing application icon and interface remain authoritative under PRODUCT.md. Shared semantic tokens live in src/styles/_tokens.scss, shell geometry in src/styles/_layout.scss, and shared styles in src/styles/app.scss. Components own their interaction details.

This refresh documents the implemented UI, without changing application behavior or IPC contracts. Evidence is source inspection and the user-supplied overview screenshot, which shows the removed footer. Current full-window captures remain unavailable after UI-tool timeouts; visual review requires recapture. Build and test results do not establish full visual or cross-platform validation.

**Key Characteristics:**
- System typography and compact hierarchy.
- Blue selection on neutral light and dark surfaces.
- Bounded data regions with visible controls.

## Colors

Blue identifies selection, navigation and primary actions. Neutral background, surface, text and border roles organize the workspace. Green, amber and red convey status using paired foreground/background tokens. The frontmatter records light and dark values; suffix `-dark` identifies the dark-theme override of the CSS variable.

**The Theme Pair Rule.** Use the matching light or dark semantic token set together; selected backgrounds and accent text have separate roles.

## Typography

Use the localized system stack for app text. Heading and navigation use 16px, card titles and header status use 14px, body/data use 13px, captions use 12px, and prominent metrics use 24px. The technical-data font intentionally uses `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`; retain these fallbacks for logs and technical values rather than treating them as decorative type. Use tabular numerals where implemented.

## Layout

The desktop window defaults to 980 × 760 with a minimum of 900 × 640. A fixed 168px sidebar sits beside the flexible workspace; it has no collapse control or collapsed state. Navigation rows are 44px high with 22px icons aligned left and labels centered in the remaining width. The header is 52px high. There is no bottom status bar. Main padding and card gaps are 12px.

Overview fills available height with `flex: 1 1 0px`, `min-height: 0`, and grid rows `auto minmax(164px, 1fr) minmax(176px, 1fr)`. Its lower rows contain two equal columns. Hero vertical padding and internal gap are 24px. The main region can scroll when minimum content requires it; large quick-node lists scroll internally rather than expanding the overview's initial flex size. Other dense data regions retain bounded internal scrolling.

**The Control Alignment Rule.** Dense data toolbars align search and select triggers at the same compact height.

## Elevation & Depth

Cards are flat at rest (`--shadow-card: none`); thin borders and tonal surfaces provide separation. Hover, floating-menu and control shadows use the shared theme tokens. Focus uses a visible button outline or a field/select border treatment. Fast and normal motion tokens are 120ms and 180ms; existing shared button transitions are 150ms. Preserve reduced-motion handling.

## Shapes

Use 12px card corners, 8px fields and standard buttons, 6px compact controls, and fully rounded pills. The connect control is a 64px circle with a 40px icon. Borders are generally 1px; clipped data containers retain restrained hover fills.

## Components

- **Shared controls:** reuse BaseButton, IconButton, BaseInput, ToggleSwitch, SegmentedControl, Card, EmptyState, ProgressBar, StatusIndicator, SidebarNav and DataTable. Keep existing disabled, loading, focus and localized states.
- **Buttons:** neutral bordered actions, blue primary actions and theme-aware destructive/ghost/link variants. Standard controls are 32px high; connect is the distinct circular action.
- **SearchField and SelectMenu:** preserve search clearing, case/word/regex options, invalid-regex feedback, selected labels and keyboard navigation. Menus retain their floating elevation and focus restoration.
- **Sidebar brand:** the existing ClashNova logo is 36px and its wordmark is 20px, controlled by `--icon-brand` and `--font-brand`.
- **Navigation:** stronger default label text (`--strong`), muted icons and blue-tinted selected rows; labels truncate with full-text hints. Icons remain left while labels center in the remaining space, with 8px inline-end padding shifting the text center 4px toward the icons.
- **Header status:** preserve the original pill with an 8px dot, 14px text and 5px × 12px padding. Existing good/fair/bad theme classes communicate the actual business state; do not substitute plain dot-and-text styling.
- **Overview height boundary:** the overview flex item has `min-height: 0`; each two-column row uses `grid-template-rows: minmax(0, 1fr)`. Traffic and subscription cards also allow shrinking. Never use content-based minimum heights or a 100% minimum height here: long quick-node lists must scroll inside their card without increasing both flexible grid rows. Scoped browser regression verification used the actual page with a populated quick-node list at 980×760 (light) and 900×640 (dark); cards remained bounded and list overflow stayed internal. This does not validate native runtime or live traffic.
- **TrafficCard:** independent overview component using the existing native timestamped traffic history, bounded to a 60-point chart window. Display live upload/download evidence without generating synthetic traffic.
- **Connections page:** one full-height card contains the shared three-option SegmentedControl (Applications / Connections / Rules) at top left and stacked statistics at top right. The compact header has 12px vertical padding; the switch uses the same tinted track and raised selected segment as the overview. The search field shares one row with the application-policy filter in application view, or the active/closed switch and connection actions in connection view. The table scrolls internally; no monitoring footer is shown. Connection-view status filters, application scope, details and close actions remain available. Application columns align left and download rates use the accent text color.
- **Large data:** nodes and connections use virtualization; logs retain their existing virtual list. The connections page uses 48px application rows and 40px connection rows, matching each virtual row pitch. Quick-node content scrolls within its card. Rules keep bounded pagination and existing search/filter behavior.

## Do's and Don'ts

- Do reuse the existing theme variables and UI components.
- Do keep keyboard focus visible and localize labels and states.
- Do truncate dense table values with access to their full text.
- Do preserve native data sources and existing business behavior during visual changes.
- Don't hard-code light colors into dark surfaces.
- Don't replace the established icon or desktop shell for a page addition.
- Don't reintroduce a collapsible sidebar or bottom status bar.
- Don't treat build success or an overview screenshot as full visual validation.

The sidebar has no standalone Rules destination. Rules search, source filters, toggles, pagination and editing live under Connections → Rules, within the same outer card.
