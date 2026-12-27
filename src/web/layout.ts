/** Picks one arrangement from the space available, so folding, opening or turning a phone only moves things around and never reloads the player. */
export type Fold = "flat" | "book" | "table";
export function pickLayout(w: number, h: number, fold: Fold): { layout: "desk" | "split" | "stack"; rail: boolean } {
  if (fold === "table") return { layout: "stack", rail: false };
  if (fold === "book" || (w > h && h <= 700 && w >= 560 && w < 1100)) return { layout: "split", rail: true };
  if (w <= 820) return { layout: "stack", rail: w >= 440 && h < 760 };
  return { layout: "desk", rail: false };
}
export function watchLayout(onFold: (f: Fold) => void) {
  const root = document.documentElement, book = matchMedia("(horizontal-viewport-segments: 2)"), table = matchMedia("(vertical-viewport-segments: 2)");
  let native: Fold | null = null, last: Fold = "flat";
  const apply = () => {
    const fold = native ?? (book.matches ? "book" : table.matches ? "table" : "flat"), { layout, rail } = pickLayout(innerWidth, innerHeight, fold);
    root.dataset.layout = layout; root.dataset.rail = rail ? "on" : "off"; root.dataset.fold = fold; root.dataset.short = String(innerHeight < 540);
    if (fold !== last) onFold((last = fold));
  };
  // The iPhone app calls this from the system's hinge events; browsers that know about folds use the media queries above.
  (window as any).saajFold = (f: Fold | null) => { native = f; apply(); };
  apply(); addEventListener("resize", apply); book.addEventListener("change", apply); table.addEventListener("change", apply);
}
