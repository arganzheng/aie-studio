import type { Unsent } from '../lib/unsent';
import { parseAttachedFiles } from '../lib/fileAttachments';

// Model: web.UnsentMessages — messages the server has not confirmed, after
// the conversation. "Sending…" shows only when it takes a while (CSS).
export function UnsentMessages({ items, onRetry, onDiscard }: {
  items: readonly Unsent[];
  onRetry: (id: string) => void;
  onDiscard: (id: string) => void;
}) {
  return items.map((m) => {
    const sent = m.text ? parseAttachedFiles(m.text) : null;
    const files = sent?.files.length ?? 0;
    return (
      <div key={m.id} className={`msg msg-user msg-unsent ${m.state}`}>
        {m.images.length > 0 && (
          <div className="msg-images">
            {m.images.map((p, i) => <img key={i} src={`data:${p.mediaType};base64,${p.data}`} className="msg-image" alt="" />)}
          </div>
        )}
        {sent?.text && <div>{sent.text}</div>}
        {files > 0 && <div className="msg-unsent-files">{files} attached file{files === 1 ? '' : 's'}</div>}
        {m.state === 'sending' ? (
          <div className="msg-unsent-state" role="status">Sending…</div>
        ) : (
          <div className="msg-unsent-state" role="alert">
            <span>Not delivered</span>
            <button type="button" onClick={() => onRetry(m.id)}>Retry</button>
            <button type="button" onClick={() => onDiscard(m.id)}>Discard</button>
          </div>
        )}
      </div>
    );
  });
}
