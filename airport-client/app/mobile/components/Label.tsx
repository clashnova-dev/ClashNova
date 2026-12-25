// Text laid out as the Flutter app lays it out. A style there that leaves something out inherits
// it from bodyMedium: 14 px, a line height of 1.43 and 0.25 of letter spacing; the styles the theme
// gives whole (the app bar title, button labels) keep the font's own line height.
//
// Two things iOS does that Flutter does not are undone here:
// - Chinese, Japanese and Korean fall back to the UI cuts of their fonts, which are smaller than
//   the ones Flutter falls back to, so the fonts are named.
// - SF Pro gets Apple's size-dependent tracking, taken back off the letter spacing.
import { platform, Text } from "nsh";
import { localeCode } from "../i18n.ts";

export type Weight = "400" | "500" | "600" | "700";

const apple = platform.os === "ios";

// SF Pro's tracking in points, by size.
const tracking: Record<number, number> = {
  10: 0.12, 11: 0.06, 12: 0, 13: -0.08, 14: -0.15, 15: -0.23, 16: -0.31, 17: -0.43, 18: -0.44,
  19: -0.45, 20: -0.45, 22: -0.26, 24: 0.07, 26: 0.22, 28: 0.38, 30: 0.4, 32: 0.41,
};

// Characters SF Pro does not draw: they come from the fallback font, which has no tracking. The
// middle dot is split off too. On a Chinese device SF sets it with a full-width glyph; Flutter does
// the same only in text that opens with CJK, so elsewhere Helvetica Neue draws the narrow one.
const special = /([\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]+|\u00B7)/;
// The ones among them that are not Hangul: PingFang or Hiragino draws them.
const ideograph = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;

function fontFamily(): string | undefined {
  if (!apple) return undefined;
  const code = localeCode();
  const fallback = code === "ja" ? "Hiragino Sans" : code === "ko" ? "Apple SD Gothic Neo" : "PingFang SC";
  // Hangul in another language's text takes the same Korean font Flutter falls back to.
  return `system-ui, '${fallback}', 'Apple SD Gothic Neo'`;
}

/** Letter spacing for text SF Pro draws, with its own tracking taken back off. */
function latinSpacing(size: number, spacing = 0.25): number {
  return spacing - (apple ? (tracking[size] ?? 0) : 0);
}

export function textStyle(
  size: number,
  weight: Weight = "400",
  { height = 1.43, spacing = 0.25, ideographs = false }: { height?: number | null; spacing?: number; ideographs?: boolean } = {}
) {
  // Flutter rounds each line to a whole point.
  const line = height === null ? null : Math.round(size * height);
  const pingFang = apple && ideographs;
  // What follows was measured against the Flutter app on iOS 26.
  // A line holding PingFang comes out a point taller than asked at these sizes.
  const tall: Record<number, number> = { 12: 17, 13: 18, 15: 21 };
  const excess = pingFang && tall[size] === line ? 1 : 0;
  // Large text sits a little higher here than in Flutter, unless it is a PingFang line given more
  // than the font's own 1.4; so does a 15 point PingFang label in its own line height.
  const roomy = pingFang && line !== null && line > size * 1.4;
  const large = apple && size >= 18 && !roomy;
  const label = pingFang && size === 15 && line === null;
  const drop = large ? Math.round(size * 0.034 * 3) / 3 : label ? 2 / 3 : 0;
  return {
    fontSize: size,
    fontWeight: weight,
    letterSpacing: spacing,
    fontFamily: fontFamily(),
    ...(line === null ? {} : { lineHeight: line }),
    ...(drop || excess ? { marginTop: drop, marginBottom: -drop - excess } : {}),
  };
}

export function Label(props: {
  text: string;
  size?: number;
  weight?: Weight;
  /** Flutter's letterSpacing. */
  spacing?: number;
  /** Flutter's line height multiple; null for the font's own. */
  height?: number | null;
  /** Color, truncation and flex. */
  class?: string;
  style?: Record<string, unknown>;
}) {
  const size = () => props.size ?? 14;
  const spacing = () => props.spacing ?? 0.25;
  // Split at the special characters: the odd pieces are theirs.
  const runs = () => {
    const narrowDots = !ideograph.test(props.text.charAt(0));
    return props.text
      .split(special)
      .map((text, index) => ({
        text,
        dot: text === "\u00B7" && narrowDots,
        wide: index % 2 === 1 && text !== "\u00B7",
      }))
      .filter(run => run.text);
  };
  // Helvetica Neue's bold dot is wider than the one Flutter draws.
  const trim = () => (props.weight === "600" || props.weight === "700" ? size() * 0.09 : 0);
  const runStyle = (run: { dot: boolean; wide: boolean }) => ({
    letterSpacing: run.wide ? spacing() : run.dot ? spacing() - trim() : latinSpacing(size(), spacing()),
    ...(run.dot && apple ? { fontFamily: "Helvetica Neue" } : {}),
  });
  const style = () => ({
    ...textStyle(size(), props.weight, {
      height: props.height === undefined ? 1.43 : props.height,
      spacing: spacing(),
      ideographs: ideograph.test(props.text),
    }),
    ...props.style,
  });
  return (
    <Text class={props.class} style={style()}>
      <Each of={runs()}>
        {run => <Text style={runStyle(run())}>{run().text}</Text>}
      </Each>
    </Text>
  );
}
