// The status tones of lib/theme.dart, and the latency grading of lib/widgets.dart.

export type Tone = "good" | "fair" | "bad" | "idle" | "muted" | "brand";

// The classes of each tone, spelled out so that every one is in the stylesheet.
export const tones: Record<Tone, { text: string; bg: string; tint: string; fill: string }> = {
  good: { text: "text-good", bg: "bg-good/12", tint: "tint-good", fill: "bg-good" },
  fair: { text: "text-fair", bg: "bg-fair/12", tint: "tint-fair", fill: "bg-fair" },
  bad: { text: "text-bad", bg: "bg-bad/12", tint: "tint-bad", fill: "bg-bad" },
  idle: { text: "text-idle", bg: "bg-idle/12", tint: "tint-idle", fill: "bg-idle" },
  muted: { text: "text-muted-foreground", bg: "bg-muted-foreground/12", tint: "tint-muted-foreground", fill: "bg-muted-foreground" },
  brand: { text: "text-primary", bg: "bg-primary/12", tint: "tint-primary", fill: "bg-primary" },
};

/** The latency colors the Flutter app grades with. */
export function latencyTone(ms: number): Tone {
  return ms <= 100 ? "good" : ms <= 300 ? "fair" : "bad";
}
