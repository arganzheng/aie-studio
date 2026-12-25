// Model: server.ReadSdkTranscript — the whole conversation of a session, the
// part before a compaction included. getSessionMessages() answers what Claude
// still has in view: after a compaction, only what came since. The earlier
// messages are still in the transcript file, so they are read from there.
//
// A transcript can be hundreds of MB (images are kept in it), so it is not
// read again for every page. An index of its records (where each one is, what
// it follows) is kept in memory; as Claude Code only appends to the file, the
// index reads on from where it stopped. A page then reads its own records.
import fsp from 'node:fs/promises';
import { isPrompt } from './transcript-window.js';
import { PLAN_TOOLS } from './plan-tools.js';

export type IndexedRecord = {
  uuid: string;
  parent: string | null;
  type: string;
  // Byte range in the file.
  start: number;
  length: number;
  // When it was written.
  timestamp?: string;
  sidechain: boolean;
  // Not part of the conversation (a note for the model).
  hidden: boolean;
  prompt: boolean;
  // Position among the records.
  pos: number;
  // keptTail: the last of the messages the compaction carried over as they
  // were; what comes next may follow that one instead of the summary.
  boundary?: { logicalParent: string | null; keptTail: string | null; trigger: string | null; at: string | null };
  // A compaction's summary.
  summary: boolean;
  // The API message an assistant record is part of; the assistant record a
  // tool result answers. Parallel tool calls branch: one branch alone does
  // not have them all.
  messageId?: string;
  answers?: string;
  // The plan tools' calls and results in it (plan-tools.ts), nothing else.
  plan?: { message: { content: unknown[] } };
};

export type TranscriptIndex = {
  file: string;
  ino: number;
  // How far the file has been read: always the end of a line.
  end: number;
  records: IndexedRecord[];
  byUuid: Map<string, IndexedRecord>;
  // A slash command's record → what it printed (local-command-output.ts).
  commandOutput: Map<string, string>;
  planCalls: Set<string>;
  // A compaction's keptTail → the compaction.
  keptTails: Map<string, IndexedRecord>;
};

export function emptyIndex(file: string, ino = 0): TranscriptIndex {
  return { file, ino, end: 0, records: [], byUuid: new Map(), commandOutput: new Map(), planCalls: new Set(), keptTails: new Map() };
}

// Pure: a message taken in while Claude worked is not written as a message but
// as an attachment; this is the message it was (as getSessionMessages() has
// it). Anything else is returned as it is.
export function asMessage(o: any): any {
  const a = o?.type === 'attachment' ? o.attachment : null;
  if (a?.type !== 'queued_command' || a.isMeta === true || (typeof a.prompt !== 'string' && !Array.isArray(a.prompt))) return o;
  return { type: 'user', uuid: typeof a.source_uuid === 'string' ? a.source_uuid : o.uuid, parentUuid: o.parentUuid, isSidechain: o.isSidechain, timestamp: a.timestamp ?? o.timestamp, message: { role: 'user', content: a.prompt } };
}

// Pure but for `ix`: one line of the file, at `start`.
export function indexLine(ix: TranscriptIndex, line: string, start: number, length: number): void {
  if (!line.includes('"uuid"')) return;
  let o: any;
  try { o = JSON.parse(line); } catch { return; }
  if (typeof o?.uuid !== 'string' || ix.byUuid.has(o.uuid)) return;
  const own = o.uuid as string;
  o = asMessage(o);
  const content = o.message?.content;
  const rec: IndexedRecord = {
    uuid: o.uuid,
    parent: typeof o.parentUuid === 'string' ? o.parentUuid : null,
    type: String(o.type ?? ''),
    start, length,
    timestamp: typeof o.timestamp === 'string' ? o.timestamp : undefined,
    sidechain: o.isSidechain === true,
    hidden: o.isMeta === true,
    summary: o.isCompactSummary === true,
    prompt: isPrompt(o),
    pos: ix.records.length,
  };
  if (o.type === 'system' && o.subtype === 'compact_boundary') {
    rec.boundary = {
      logicalParent: typeof o.logicalParentUuid === 'string' ? o.logicalParentUuid : null,
      keptTail: typeof o.compactMetadata?.preservedSegment?.tailUuid === 'string' ? o.compactMetadata.preservedSegment.tailUuid : null,
      trigger: typeof o.compactMetadata?.trigger === 'string' ? o.compactMetadata.trigger : null,
      at: typeof o.timestamp === 'string' ? o.timestamp : null,
    };
    if (rec.boundary.keptTail) ix.keptTails.set(rec.boundary.keptTail, rec);
  }
  if (o.type === 'system' && o.subtype === 'local_command' && rec.parent && typeof o.content === 'string') ix.commandOutput.set(rec.parent, o.content);
  if (o.type === 'assistant' && typeof o.message?.id === 'string') rec.messageId = o.message.id;
  if (Array.isArray(content)) {
    if (o.type === 'user' && rec.parent && content.some((b: any) => b?.type === 'tool_result')) rec.answers = rec.parent;
    const plan = content.filter((b: any) => {
      if (b?.type === 'tool_use' && PLAN_TOOLS.has(b.name)) { ix.planCalls.add(b.id); return true; }
      return b?.type === 'tool_result' && ix.planCalls.has(b.tool_use_id);
    });
    if (plan.length) rec.plan = { message: { content: plan } };
  }
  ix.records.push(rec);
  ix.byUuid.set(rec.uuid, rec);
  // What follows a message taken in mid-turn names the attachment.
  if (own !== rec.uuid) ix.byUuid.set(own, rec);
}

// Pure: the conversation that ended at `leaf`, back to the compaction before
// it (or the start). `boundary`: that compaction.
export function segmentEndingAt(ix: TranscriptIndex, leaf: IndexedRecord): { records: IndexedRecord[]; boundary: IndexedRecord | null } {
  const chain = new Set<IndexedRecord>();
  let boundary: IndexedRecord | null = null;
  for (let r: IndexedRecord | undefined = leaf; r && !chain.has(r);) {
    if (r.boundary) { boundary = r; break; }
    chain.add(r);
    const kept = r.parent ? ix.keptTails.get(r.parent) : undefined;
    if (kept && kept.pos < r.pos) {
      boundary = kept;
      const summary = ix.records.slice(kept.pos + 1, r.pos).find((x) => x.summary && x.parent === kept.uuid);
      if (summary) chain.add(summary);
      break;
    }
    r = r.parent ? ix.byUuid.get(r.parent) : undefined;
  }
  // The other branches of parallel tool calls: the rest of the same API
  // message, then the results that answer any of it.
  const from = boundary ? boundary.pos : 0;
  const messages = new Set<string>();
  for (const r of chain) if (r.messageId) messages.add(r.messageId);
  for (let i = from; i <= leaf.pos; i++) {
    const r = ix.records[i];
    if (!r.sidechain && r.messageId && messages.has(r.messageId)) chain.add(r);
  }
  for (let i = from; i <= leaf.pos; i++) {
    const r = ix.records[i];
    const call = r.answers && !r.sidechain ? ix.byUuid.get(r.answers) : undefined;
    if (call && chain.has(call)) chain.add(r);
  }
  const records = [...chain].filter((r) => (r.type === 'user' || r.type === 'assistant') && !r.sidechain && !r.hidden).sort((a, b) => a.pos - b.pos);
  return { records, boundary };
}

// Pure: what the conversation was when it was compacted at `boundary`. The
// record it names as its predecessor is not always in the file; then it is
// the last one written before it.
export function leafBefore(ix: TranscriptIndex, boundary: IndexedRecord): IndexedRecord | null {
  const named = boundary.boundary?.logicalParent ? ix.byUuid.get(boundary.boundary.logicalParent) : undefined;
  if (named && named.pos < boundary.pos) return named;
  for (let i = boundary.pos - 1; i >= 0; i--) {
    const r = ix.records[i];
    if (!r.sidechain && (r.type === 'user' || r.type === 'assistant')) return r;
  }
  return null;
}

export type OlderRecord = { record: IndexedRecord; compacted?: { trigger: string | null; at: string | null } };

// Pure: everything said before the messages Claude has in view (`inView`,
// from getSessionMessages), oldest first. The last message before each
// compaction says so in `compacted`.
export function olderThan(ix: TranscriptIndex, inView: readonly { uuid: string }[]): OlderRecord[] {
  const first = inView.map((m) => ix.byUuid.get(m.uuid)).find((r) => r !== undefined);
  if (!first) return [];
  // A compaction can carry the last messages over: they are in view.
  const seen = new Set(inView.map((m) => m.uuid));
  const parts: OlderRecord[][] = [];
  const passed = new Set<IndexedRecord>();
  let { boundary } = segmentEndingAt(ix, first);
  while (boundary && !passed.has(boundary)) {
    passed.add(boundary);
    const leaf = leafBefore(ix, boundary);
    if (!leaf) break;
    const seg = segmentEndingAt(ix, leaf);
    const part: OlderRecord[] = [];
    for (const record of seg.records) {
      if (seen.has(record.uuid)) continue;
      seen.add(record.uuid);
      part.push({ record });
    }
    if (part.length) part[part.length - 1].compacted = { trigger: boundary.boundary!.trigger, at: boundary.boundary!.at };
    parts.unshift(part);
    boundary = seg.boundary;
  }
  return parts.flat();
}

// ----- the file ------------------------------------------------------------

const MAX_FILES = 24;
const CHUNK = 4 * 1024 * 1024;
const indexes = new Map<string, TranscriptIndex>();
const reading = new Map<string, Promise<TranscriptIndex>>();

async function readOn(file: string): Promise<TranscriptIndex> {
  const fh = await fsp.open(file, 'r');
  try {
    const st = await fh.stat();
    let ix = indexes.get(file);
    // Not the file it was (replaced, or cut by a revert): from the start.
    if (!ix || ix.ino !== st.ino || st.size < ix.end || !await endsLine(fh, ix.end)) ix = emptyIndex(file, st.ino);
    let rest: Buffer[] = [];
    let at = ix.end;
    while (at < st.size) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, st.size - at));
      const { bytesRead } = await fh.read(buf, 0, buf.length, at);
      if (bytesRead === 0) break;
      const chunk = buf.subarray(0, bytesRead);
      at += bytesRead;
      let from = 0;
      for (let nl = chunk.indexOf(10, from); nl >= 0; nl = chunk.indexOf(10, from)) {
        const line = rest.length ? Buffer.concat([...rest, chunk.subarray(from, nl)]) : chunk.subarray(from, nl);
        rest = [];
        indexLine(ix, line.toString('utf8'), ix.end, line.length);
        ix.end += line.length + 1;
        from = nl + 1;
      }
      // An unfinished last line stays unread until its end is written.
      if (from < chunk.length) rest.push(chunk.subarray(from));
    }
    indexes.delete(file);
    indexes.set(file, ix);
    if (indexes.size > MAX_FILES) indexes.delete(indexes.keys().next().value!);
    return ix;
  } finally {
    await fh.close();
  }
}

async function endsLine(fh: fsp.FileHandle, end: number): Promise<boolean> {
  if (end === 0) return true;
  const b = Buffer.alloc(1);
  await fh.read(b, 0, 1, end - 1);
  return b[0] === 10;
}

// The file's index, up to date. One reader at a time per file.
export async function transcriptIndex(file: string): Promise<TranscriptIndex> {
  const before = reading.get(file) ?? Promise.resolve();
  const p = before.catch(() => {}).then(() => readOn(file));
  reading.set(file, p as Promise<TranscriptIndex>);
  try { return await p; } finally { if (reading.get(file) === p) reading.delete(file); }
}

// The records themselves, as they are in the file.
export async function readRecords(file: string, records: readonly IndexedRecord[]): Promise<any[]> {
  if (records.length === 0) return [];
  const fh = await fsp.open(file, 'r');
  try {
    const out: any[] = [];
    for (const r of records) {
      const buf = Buffer.allocUnsafe(r.length);
      await fh.read(buf, 0, r.length, r.start);
      out.push(asMessage(JSON.parse(buf.toString('utf8'))));
    }
    return out;
  } finally {
    await fh.close();
  }
}
