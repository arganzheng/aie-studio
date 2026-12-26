// Model: SideChat — what the panel keeps of a side conversation, and what a
// new connection is told of it. Pure; the panel is components/SideChat.tsx.

// branch: what a side chat was opened about — a message (model:
// web.MessageActions) or a passage selected in one (passage: true).
// quotes: passages of the side chat itself quoted with a question.
// sent: the question as it went to Claude (what it is about quoted first),
// when that differs from what is shown.
export type SideLine = {
  role: 'user' | 'assistant' | 'tool' | 'note' | 'branch';
  text: string;
  passage?: boolean;
  quotes?: string[];
  sent?: string;
};

// The side conversation as text: for a new copy of the session, which was not
// there for it, and for the child session it continues in.
export function sideTranscript(lines: readonly SideLine[]): string {
  return lines
    .filter((l) => l.role === 'user' || l.role === 'assistant')
    .map((l) => `${l.role === 'user' ? 'Me' : 'Claude'}: ${l.sent ?? l.text}`)
    .join('\n\n')
    .slice(-20_000);
}

// The question still waiting for its answer when the lines were last kept, or
// null. An answer ends with Claude's text; anything else that ends a question
// (stopped, an error) leaves a note.
export function unanswered(lines: readonly SideLine[]): SideLine | null {
  const last = lines[lines.length - 1];
  if (last?.role !== 'user' && last?.role !== 'tool') return null;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].role === 'user') return lines[i];
  return null;
}

// Notes older versions left whenever the side chat lost its memory.
export function withoutRestartNotes(lines: readonly SideLine[]): SideLine[] {
  return lines.filter((l) => !(l.role === 'note' && /^(Reconnected:|Started again from the session)/.test(l.text)));
}
