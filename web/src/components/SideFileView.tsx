import { useState } from 'react';
import type { ChatQuote } from '../lib/addToChat';
import type { OpenFile } from '../lib/fileRefs';
import type { Theme } from '../types';
import { FileActions } from './FileActions';
import { Viewer } from './Viewer';

// Model: web.SideFile — a file named in the conversation, open beside it:
// read it, select in it to "Add to chat", copy or download it. jump.seq changes each time it is
// asked for again: the file is read afresh and `line` shown.
export function SideFileView({ projectId, path, jump, theme, onOpenFile, onOpenInMain, onAddToChat }: {
  projectId: string;
  path: string;
  jump: { line?: number; seq: number } | null;
  theme: Theme;
  // A link inside the file.
  onOpenFile: OpenFile;
  onOpenInMain: () => void;
  onAddToChat?: (quote: ChatQuote, opts?: { quiet?: boolean }) => boolean;
}) {
  const [reload, setReload] = useState(0);
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="side-view side-files">
      <div className="side-view-head">
        <span className="side-file-path" title={path}>{path}</span>
        <span className="side-file-actions">
          <FileActions projectId={projectId} path={path} text={text} />
          <button type="button" className="side-back" onClick={() => setReload((n) => n + 1)} title="Read the file again" aria-label="Reload">⟳</button>
          <button type="button" className="side-back" onClick={onOpenInMain} title="Open as a tab in the main area" aria-label="Open in the main area">⤢</button>
        </span>
      </div>
      <div className="side-file-body">
        <Viewer key={`${jump?.seq ?? 0}:${reload}`} projectId={projectId} file={{ path }} line={jump?.line} theme={theme} onOpenFile={onOpenFile} onAddToChat={onAddToChat} onText={setText} />
      </div>
    </div>
  );
}
