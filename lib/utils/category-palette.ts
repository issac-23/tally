/**
 * Category colours: muted hues that avoid the runway-health colours
 * (green/amber/orange/red) and the brand blue, so colour on a category never
 * reads as a status. The category icon stays the non-colour cue.
 * Contrast is against the chart-paper ground #E6ECE4 (all >= 3:1).
 */
export const CATEGORY_PALETTE = [
  "#2F7E8A", // teal   3.9
  "#7A58B0", // violet 4.5
  "#98467F", // plum   5.0
  "#B8566F", // rose   3.8
  "#82603F", // cocoa  4.7
  "#327A9C", // steel  4.0
  "#5E6B78", // slate  4.5
] as const;

/** Fallback for uncategorised spend and rows with no stored colour. */
export const CATEGORY_NEUTRAL = "#6F7780"; // 3.8
