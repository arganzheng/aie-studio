// Model: web.WorkGroups — narration. Opus 5.5 / Fable 5.2 write some of what
// they say to the user ("Both prototypes render; I'm moving the dot to the
// corner") as a thinking block of the kind "narration", not as text. The
// model takes it as said to the user: asked to reply to a message, it
// narrates, then says "I've already answered you above" (seen 2026-12-06).
// Ordinary thinking comes with its text withheld; narration with its text.
// So narration is shown as what Claude said, not folded away as a thought.
//
// The kind is only in the block's signature: base64 of a protobuf whose
// header names it ("…B\tnarration…", "…B\bthinking…").

const HEAD = 96; // base64 chars: the header is in the first ~40 bytes

export function isNarration(block: { type?: unknown; thinking?: unknown; signature?: unknown } | null | undefined): boolean {
  if (!block || block.type !== 'thinking') return false;
  if (typeof block.thinking !== 'string' || !block.thinking.trim()) return false;
  return signatureKind(block.signature) === 'narration';
}

export function signatureKind(signature: unknown): string | null {
  if (typeof signature !== 'string' || signature.length < 8) return null;
  let head: string;
  try {
    const s = signature.slice(0, HEAD);
    head = atob(s.slice(0, s.length - (s.length % 4)));
  } catch {
    return null;
  }
  return /narration/.test(head) ? 'narration' : /thinking/.test(head) ? 'thinking' : null;
}
