// Model: LostWork — the server's message to a session whose background work a
// restart cut off (server/src/lost-work.ts lostWorkMessage). Parsed here so
// the chat shows it as a card, not as something the user typed.
export function parseLostWork(text: string): { body: string } | null {
  const m = /^\[Background work interrupted\]\n\n([\s\S]*)$/.exec(text);
  if (!m) return null;
  // The last paragraph is for the agent, not the reader.
  return { body: m[1].split('\n\n').filter((p) => !p.startsWith('(Sent automatically by aie-studio;')).join('\n\n') };
}
