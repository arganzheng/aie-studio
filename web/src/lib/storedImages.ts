// Model: server.ReadSdkTranscript — an image of the stored conversation comes
// as an address on this server, not as its data. It ends in the image's size
// when that is known (?size=800x600).

const STORED = /\/api\/projects\/[\w%.-]+\/sdk-sessions\/[\w%.-]+\/images\/[\w%.-]+\/[\d.]+(?:\?size=\d+x\d+)?/g;

export function storedImageUrl(source: any): string | null {
  return source?.type === 'url' && typeof source.url === 'string' && source.url.startsWith('/api/') ? source.url : null;
}

// Pure: the space the image takes in the chat (the limits of .msg-image and
// .tool-image), so nothing moves when it arrives.
export function imagePlace(src: string): { width: number; aspectRatio: string } | undefined {
  const m = /^\/api\/.*\?size=(\d+)x(\d+)$/.exec(src);
  const w = Number(m?.[1]), h = Number(m?.[2]);
  if (!m || !w || !h) return undefined;
  return { width: Math.round(w * Math.min(1, 640 / w, 480 / h)), aspectRatio: `${w} / ${h}` };
}

export async function imageDataUrl(src: string): Promise<string> {
  if (src.startsWith('data:')) return src;
  const r = await fetch(src);
  if (!r.ok) throw new Error(`image not available (HTTP ${r.status})`);
  const blob = await r.blob();
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

// An exported document has to hold its images: their addresses mean nothing
// outside this app.
export async function inlineStoredImages(text: string, load: (src: string) => Promise<string> = imageDataUrl): Promise<string> {
  const data = new Map<string, string>();
  for (const src of new Set(text.match(STORED) ?? [])) data.set(src, await load(src));
  return text.replace(STORED, (src) => data.get(src) ?? src);
}
