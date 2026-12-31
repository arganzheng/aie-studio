// The fold / unfold triangle of the sidebar's lists. Drawn, not typed: ▸ and
// ▾ are tiny in most fonts and differ in size from one to the other.
export function Caret({ open }: { open: boolean }) {
  return (
    <svg className={`caret${open ? ' open' : ''}`} viewBox="0 0 14 14" width="14" height="14" fill="currentColor" aria-hidden="true">
      <path d="M4.2 2.6v8.8c0 .7.8 1.1 1.3.6l5-4.4a.8.8 0 0 0 0-1.2l-5-4.4c-.5-.5-1.3-.1-1.3.6z" />
    </svg>
  );
}
