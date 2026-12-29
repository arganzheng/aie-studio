import { useEffect, useRef, useState } from 'react';
import type { ChatQuote } from '../lib/addToChat';
import { copyText } from '../lib/clipboard';
import { triggerDownload } from '../lib/download';
import type { OpenFile } from '../lib/fileRefs';
import type { Theme } from '../types';
import { Viewer } from './Viewer';

// Model: web.SideFile — take an open file with you: Copy (its text as stored,
// Markdown source included) and Download (any file). `text` is what the viewer
// loaded: null while loading and for a file it shows no text of (an image, a
// binary, one too large to show), where only Download works.
export function FileActions({ projectId, path, text }: { projectId: string; path: string; text: string | null }) {
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    if (!text) return;
    setNote((await copyText(text)) ? 'Copied ✓' : 'Copy failed');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNote(null), 1500);
  };
  return (
    <>
      <button type="button" className="side-back" onClick={() => void copy()} disabled={!text} title={text ? 'Copy the whole file' : 'No text to copy'} aria-live="polite">{note ?? 'Copy'}</button>
      <button type="button" className="side-back" onClick={() => triggerDownload(projectId, path)} title="Download the file">Download</button>
    </>
  );
}

// A file tab in the main area: the viewer under a bar with the actions.
export function FileTabView({ projectId, path, theme, onOpenFile, onAddToChat }: {
  projectId: string;
  path: string;
  theme: Theme;
  onOpenFile: OpenFile;
  onAddToChat?: (quote: ChatQuote, opts?: { quiet?: boolean }) => boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="side-view side-files">
      <div className="side-view-head">
        <span className="side-file-path" title={path}>{path}</span>
        <span className="side-file-actions"><FileActions projectId={projectId} path={path} text={text} /></span>
      </div>
      <div className="side-file-body">
        <Viewer projectId={projectId} file={{ path }} theme={theme} onOpenFile={onOpenFile} onAddToChat={onAddToChat} onText={setText} />
      </div>
    </div>
  );
}
