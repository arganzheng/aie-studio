// Model: server.ReadSdkTranscript — images are kept in the transcript as
// base64, and a page of the conversation can hold many MB of them. The page
// names them by address instead; the browser gets each when it is shown, and
// keeps it (a record never changes).
import { IMAGE_TYPES } from './artifacts.js';

const isStored = (b: any) => b?.type === 'image' && b.source?.type === 'base64' && IMAGE_TYPES.has(b.source.media_type);

// Pure: a PNG's or JPEG's size, from its first bytes; null when they don't say.
export function imageSize(b: Buffer): { width: number; height: number } | null {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 <= b.length && b[i] === 0xff;) {
    const mark = b[i + 1];
    if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

// How much of an image (base64) is looked at for its size.
const HEAD = 64 * 1024;

// Pure: `message` with its images (pasted, or returned by a tool) replaced by
// addresses. `at` in an address: the block's index, and for an image in a
// tool's result its index there ("2", "0.1"). The address ends in the image's
// size when known (?size=800x600), so the page can keep its place free.
export function linkImages(message: any, urlOf: (at: string) => string): any {
  if (!Array.isArray(message?.content)) return message;
  const link = (b: any, at: string) => {
    if (!isStored(b)) return b;
    const size = imageSize(Buffer.from(String(b.source.data ?? '').slice(0, HEAD), 'base64'));
    return { type: 'image', source: { type: 'url', url: urlOf(at) + (size ? `?size=${size.width}x${size.height}` : ''), media_type: b.source.media_type } };
  };
  return {
    ...message,
    content: message.content.map((b: any, i: number) => (b?.type === 'tool_result' && Array.isArray(b.content)
      ? { ...b, content: b.content.map((c: any, j: number) => link(c, `${i}.${j}`)) }
      : link(b, String(i)))),
  };
}

// Pure: the image at `at` of a message.
export function imageAt(message: any, at: string): { mediaType: string; data: Buffer } | null {
  const m = /^(\d{1,4})(?:\.(\d{1,4}))?$/.exec(at);
  if (!m) return null;
  const outer = message?.content?.[Number(m[1])];
  const b = m[2] === undefined ? outer : outer?.type === 'tool_result' ? outer.content?.[Number(m[2])] : null;
  return isStored(b) ? { mediaType: b.source.media_type, data: Buffer.from(String(b.source.data ?? ''), 'base64') } : null;
}
