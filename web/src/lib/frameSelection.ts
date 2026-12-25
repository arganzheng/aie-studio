// Model: web.AddToChat in the Preview — pure helpers for a selection made
// inside the preview's frame, whose coordinates start at the frame's corner.

export type Box = { left: number; top: number; right: number; bottom: number };

// Room a page's own selection toolbar takes (blog-style: above the selection,
// or under it when the selection is near the top of the page).
const PAGE_BAR = { above: 120, height: 52 };

// Where to float the bar for a selection at `sel` (frame coordinates) in a
// frame at `frame` (window coordinates): just under it, kept inside the
// frame. null when the selection is scrolled out of the frame.
export function barPoint(frame: Box, sel: Box, barHeight: number): { x: number; y: number } | null {
  const width = frame.right - frame.left;
  const height = frame.bottom - frame.top;
  if (sel.bottom <= 0 || sel.top >= height || sel.right <= 0 || sel.left >= width) return null;
  const left = Math.max(sel.left, 0);
  const right = Math.min(sel.right, width);
  const clear = sel.top < PAGE_BAR.above ? PAGE_BAR.height : 0;
  const y = Math.min(sel.bottom + 6 + clear, height - barHeight - 4);
  return { x: frame.left + (left + right) / 2, y: frame.top + Math.max(y, 4) };
}

// The page a quote came from, as the AI on this machine can reach it. Path
// and query arrive percent-encoded; backticks and line breaks would break out
// of the code span the source is written in.
export function pageSource(port: number, path: string): string {
  return `http://localhost:${port}${path.split('#', 1)[0]}`.replace(/`/g, '%60').replace(/\s+/g, '%20');
}
