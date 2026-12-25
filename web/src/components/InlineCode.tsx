import { createContext, useContext, useEffect, useState, type HTMLAttributes, type ReactNode } from 'react';
import { candidates, codeTarget, firstExisting, knownExisting, SessionDirContext, type OpenFile } from '../lib/fileRefs';
import { useExtraPaths, useProjectId } from '../lib/projectFolders';

// Set inside a link: code there is already clickable.
export const InLinkContext = createContext(false);

// Model: web.OpenChatLink — `inline code` in a message. One that names a file
// that exists opens it, like a link; everything else stays plain code.
export function InlineCode({ projectPath, onOpenFile, children, node: _node, ...props }: {
  projectPath?: string;
  onOpenFile?: OpenFile;
  children?: ReactNode;
  node?: unknown;
} & HTMLAttributes<HTMLElement>) {
  const inLink = useContext(InLinkContext);
  const sessionDir = useContext(SessionDirContext);
  const extraPaths = useExtraPaths(projectPath);
  const projectId = useProjectId(projectPath);
  const code = typeof children === 'string' ? children : '';
  const target = !inLink && onOpenFile && projectId && code ? codeTarget(code, projectPath, extraPaths) : null;
  const places = target ? candidates(code, target.rel, sessionDir).join('\n') : '';
  const [found, setFound] = useState<{ places: string; rel: string } | null>(null);
  useEffect(() => {
    if (!places || !projectId) return;
    let gone = false;
    void firstExisting(projectId, places.split('\n')).then((rel) => { if (!gone) setFound(rel ? { places, rel } : null); });
    return () => { gone = true; };
  }, [places, projectId]);
  const rel = !places || !projectId ? null : found?.places === places ? found.rel : knownExisting(projectId, places.split('\n'));
  const el = <code {...props}>{children}</code>;
  if (!target || !rel) return el;
  return (
    <a
      href={rel}
      className="chat-ref"
      title={target.line ? `${rel}:${target.line}` : rel}
      onClick={(e) => { e.preventDefault(); onOpenFile?.(rel, target.line); }}
    >{el}</a>
  );
}
