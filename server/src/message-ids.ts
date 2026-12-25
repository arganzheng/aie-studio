import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';

// Model: web.UnsentMessages (server side) — a client that lost its
// connection sends again what it got no answer for. The message may have
// arrived all the same (only the answer was lost), so repeats are told by
// the id the client gave it.

const MIN_ID = 16;
const MAX_ID = 100;

// An id made to be unique (older clients sent short random ones).
export function isMessageId(id: unknown): id is string {
  return typeof id === 'string' && id.length >= MIN_ID && id.length <= MAX_ID;
}

// The uuid claude records the message under. Made from the client's id, so
// that the transcript says whether a message arrived even when the process
// that took it is gone.
export function messageUuid(msgId: string): string {
  const h = createHash('sha256').update(`aie-message:${msgId}`).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// A message read in the middle of a turn has no record of its own: its uuid
// is a field of the attachment that carried it. So look for the text.
export async function transcriptHas(file: string | null, uuid: string): Promise<boolean> {
  if (!file) return false;
  try { return (await fs.readFile(file)).includes(uuid); } catch { return false; }
}

// The ids one session has taken in, newest kept.
export class TakenMessages {
  private ids = new Set<string>();
  constructor(private max = 500) {}
  has(id: string): boolean { return this.ids.has(id); }
  add(id: string): void {
    this.ids.add(id);
    if (this.ids.size > this.max) this.ids.delete(this.ids.values().next().value!);
  }
}
