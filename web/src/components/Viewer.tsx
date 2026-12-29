import { useEffect, useRef, useState, type RefObject } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import type { Theme } from '../types';
import { CODE_EXT, extOf, isTextFile } from '../lib/textFiles';
import { locateLines, type ChatQuote } from '../lib/addToChat';
import { docLink, type OpenFile } from '../lib/fileRefs';
import { AddToChatSelection } from './CommentComposer';
import { PreviewSelection } from './PreviewSelection';

function prismStyle(theme: Theme) {
  return theme === 'light' ? oneLight : vscDarkPlus;
}

type Stat = { path: string; size: number; isDir: boolean; mime: string };

// Marks each block of rendered Markdown with the line it starts on.
const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre', 'tr', 'blockquote', 'hr']);
function rehypeLines() {
  const walk = (node: any) => {
    if (node.type === 'element' && BLOCKS.has(node.tagName) && node.position) node.properties = { ...node.properties, dataLine: node.position.start.line };
    node.children?.forEach(walk);
  };
  return walk;
}

// Scroll to a line of the file and mark it.
function showLine(root: HTMLElement, line: number) {
  let el: Element | undefined = root.querySelectorAll('.linenumber')[line - 1];
  if (!el) for (const b of root.querySelectorAll('[data-line]')) { if (Number((b as HTMLElement).dataset.line) <= line) el = b; else break; }
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  el.classList.add('viewer-line-hit');
}

export function Viewer({ projectId, file, line, theme, onOpenFile, onAddToChat, onText }: {
  projectId: string;
  file: { path: string };
  // Show this line (1-based) once the file is loaded.
  line?: number;
  // A link to another file, inside a Markdown file.
  onOpenFile?: OpenFile;
  theme: Theme;
  // Model: web.AddToChat — receives the composed quote (path, line span when
  // it could be located, the selected passage). Omit to disable.
  onAddToChat?: (quote: ChatQuote, opts?: { quiet?: boolean }) => boolean;
  // The file's text once loaded; null until then, and for a file that has none
  // to show (for Copy: web.SideFile). Pass a stable function.
  onText?: (text: string | null) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  // The loaded file text (null for non-text files), to locate a selection's lines.
  const sourceRef = useRef<string | null>(null);
  return (
    <div className="viewer-root" ref={rootRef}>
      <ViewerBody projectId={projectId} file={file} line={line} theme={theme} sourceRef={sourceRef} rootRef={rootRef} onOpenFile={onOpenFile} onAddToChat={onAddToChat} onText={onText} />
      {onAddToChat && (
        <AddToChatSelection
          containerRef={rootRef}
          onAddToChat={(quote) => {
            const source = sourceRef.current;
            onAddToChat({ quote, source: { path: file.path, lines: source == null ? null : locateLines(source, quote) } });
          }}
        />
      )}
    </div>
  );
}

function ViewerBody({ projectId, file, line, theme, sourceRef, rootRef, onOpenFile, onAddToChat, onText }: {
  projectId: string;
  file: { path: string };
  line?: number;
  theme: Theme;
  sourceRef: RefObject<string | null>;
  rootRef: RefObject<HTMLDivElement | null>;
  onOpenFile?: OpenFile;
  onAddToChat?: (quote: ChatQuote, opts?: { quiet?: boolean }) => boolean;
  onText?: (text: string | null) => void;
}) {
  const codeStyle = prismStyle(theme);
  const [stat, setStat] = useState<Stat | null>(null);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => { sourceRef.current = text; }, [sourceRef, text]);
  useEffect(() => { onText?.(text); }, [onText, text]);
  const [err, setErr] = useState<string | null>(null);
  const [htmlMode, setHtmlMode] = useState<'rendered' | 'source'>(line ? 'source' : 'rendered');
  const frameRef = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    if (text != null && line && rootRef.current) showLine(rootRef.current, line);
  }, [text, line, rootRef]);

  useEffect(() => {
    setStat(null); setText(null); setErr(null);
    let aborted = false;
    (async () => {
      try {
        const sr = await fetch(`/api/fs/stat?project=${projectId}&path=${encodeURIComponent(file.path)}`);
        if (!sr.ok) throw new Error(`stat failed: ${sr.status}`);
        const s: Stat = await sr.json();
        if (aborted) return;
        setStat(s);

        if (isTextFile(s.mime, file.path)) {
          const r = await fetch(`/api/fs/file?project=${projectId}&path=${encodeURIComponent(file.path)}`);
          if (!r.ok) throw new Error(`load failed: ${r.status}`);
          const t = await r.text();
          if (!aborted) setText(t);
        }
      } catch (e: any) {
        if (!aborted) setErr(e.message);
      }
    })();
    return () => { aborted = true; };
  }, [projectId, file.path]);

  if (err) return <div className="viewer-empty">Error: {err}</div>;
  if (!stat) return <div className="viewer-empty">Loading…</div>;

  const ext = extOf(file.path);
  const url = `/api/fs/file?project=${projectId}&path=${encodeURIComponent(file.path)}`;

  if (ext === 'md' || ext === 'markdown') {
    return (
      <div className="viewer-markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeLines]}
          components={{
            // Links and images are relative to the file, not to this app's
            // address (following one would leave the app).
            a({ href, children, node: _node, ...props }) {
              const link = docLink(file.path, href);
              if (link.kind === 'external') return <a href={link.href} target="_blank" rel="noopener noreferrer" {...props}>{children}</a>;
              if (link.kind === 'file' && onOpenFile) return <a href={href} title={link.rel} {...props} onClick={(e) => { e.preventDefault(); onOpenFile(link.rel, link.line); }}>{children}</a>;
              return <span title={href}>{children}</span>;
            },
            img({ src, node: _node, ...props }) {
              const link = docLink(file.path, typeof src === 'string' ? src : undefined);
              return <img src={link.kind === 'file' ? `/api/fs/file?project=${projectId}&path=${encodeURIComponent(link.rel)}` : src} {...props} />;
            },
            code({ className, children, ...props }) {
              const match = /language-(\w+)/.exec(className || '');
              const inline = !match;
              if (inline) return <code className={className} {...props}>{children}</code>;
              return (
                <SyntaxHighlighter
                  PreTag="div"
                  language={match![1]}
                  style={codeStyle as any}
                  customStyle={{ borderRadius: 6, fontSize: 12 }}
                >
                  {String(children).replace(/\n$/, '')}
                </SyntaxHighlighter>
              );
            },
          }}
        >{text ?? ''}</ReactMarkdown>
      </div>
    );
  }

  if (text === null && stat.mime.startsWith('image/')) {
    return <div className="viewer-image"><img src={url} alt={file.path} /></div>;
  }
  if (text === null && stat.mime === 'application/pdf') {
    return <iframe className="viewer-pdf" src={url} title={file.path} />;
  }
  if (text === null && stat.mime.startsWith('video/')) {
    return <div className="viewer-image"><video src={url} controls style={{ maxWidth: '100%', maxHeight: '100%' }} /></div>;
  }
  if (text === null && stat.mime.startsWith('audio/')) {
    return <div className="viewer-empty"><audio src={url} controls /></div>;
  }

  if (text !== null) {
    const lang = CODE_EXT[ext];
    // HTML defaults to a live render via /raw/<pid>/<path> (path-in-URL so
    // relative refs like <link href="./style.css"> resolve correctly). A
    // toggle button switches to syntax-highlighted source.
    const isHtml = ext === 'html' || ext === 'htm' || stat.mime === 'text/html';
    const rawUrl = isHtml
      ? `/raw/${projectId}/${file.path.split('/').map(encodeURIComponent).join('/')}`
      : null;
    const body = lang ? (
      <SyntaxHighlighter
        language={lang}
        style={codeStyle as any}
        customStyle={{ margin: 0, height: '100%', fontSize: 12 }}
        showLineNumbers
      >
        {text}
      </SyntaxHighlighter>
    ) : (
      <pre>{text}</pre>
    );
    if (rawUrl) {
      return (
        <div className="viewer-html">
          <div className="viewer-toolbar">
            <button
              type="button"
              onClick={() => setHtmlMode((m) => (m === 'rendered' ? 'source' : 'rendered'))}
            >{htmlMode === 'rendered' ? 'View source' : 'Rendered'}</button>
            <a href={rawUrl} target="_blank" rel="noopener noreferrer">Open ↗</a>
          </div>
          <div className="viewer-html-body">
            <iframe
              ref={frameRef}
              src={rawUrl}
              title={file.path}
              style={{ display: htmlMode === 'rendered' ? 'block' : 'none' }}
            />
            <div
              className="viewer-html-source"
              style={{ display: htmlMode === 'source' ? 'block' : 'none' }}
            >{body}</div>
          </div>
          {onAddToChat && <PreviewSelection frameRef={frameRef} source={() => file.path} onAddToChat={onAddToChat} />}
        </div>
      );
    }
    return body;
  }

  return <div className="viewer-empty">Binary file ({stat.mime}, {stat.size} bytes)</div>;
}
