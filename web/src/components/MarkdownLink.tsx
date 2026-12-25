import { useContext, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { resolveChatLink } from '../lib/chatLinks';
import { candidates, firstExisting, firstLine, SessionDirContext, type OpenFile } from '../lib/fileRefs';
import { useExtraPaths, useProjectId } from '../lib/projectFolders';
import { InLinkContext } from './InlineCode';

// Model: web.OpenChatLink — the <a> renderer shared by ChatPanel and
// DevinPanel's markdown. External URLs open a new browser window; in-project
// file paths open beside the chat; anything else is inert text.
export function MarkdownLink({ href, children: content, projectPath, onOpenFile, node: _node, ...props }: {
  href?: string;
  children?: ReactNode;
  projectPath?: string | null;
  onOpenFile?: OpenFile;
  node?: unknown;
} & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const extraPaths = useExtraPaths(projectPath);
  const projectId = useProjectId(projectPath);
  const sessionDir = useContext(SessionDirContext);
  const link = resolveChatLink(href, projectPath, extraPaths);
  const children = <InLinkContext.Provider value={true}>{content}</InLinkContext.Provider>;
  if (link.kind === 'external') {
    return <a href={link.href} target="_blank" rel="noopener noreferrer" {...props}>{children}</a>;
  }
  if (link.kind === 'file') {
    const title = link.lines ? `${link.rel}:${link.lines}` : link.rel;
    const open = async () => {
      const places = candidates(href ?? '', link.rel, sessionDir);
      // Only a session in its own worktree leaves a choice to look up.
      const rel = (places.length > 1 && projectId ? await firstExisting(projectId, places) : null) ?? places[0];
      onOpenFile?.(rel, firstLine(link.lines));
    };
    return (
      <a
        href={href}
        className="chat-ref"
        title={title}
        onClick={(e) => { e.preventDefault(); void open(); }}
        {...props}
      >
        {children}
      </a>
    );
  }
  return <span className="chat-link-inert" title={href}>{children}</span>;
}
