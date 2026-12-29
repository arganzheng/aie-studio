// Model: Session.queue — writing to Claude while it works.

// A slash command (`/compact`, `/plugin:cmd arg`), as opposed to text that
// starts with a path (`/tmp/x is wrong`). Written during a turn, the CLI runs
// it only once the turn has ended. Same rule as the server's
// steersRunningTurn.
export function isSlashCommand(text: string): boolean {
  return /^\s*\/[A-Za-z][\w:-]*(\s|$)/.test(text);
}

export function isCompactCommand(text: string): boolean {
  return /^\s*\/compact(\s|$)/.test(text);
}

// What the CLI writes into the conversation when the user stops a turn
// ("[Request interrupted by user]", "… for tool use]"): a note, not something
// the user typed.
export function isInterruptNote(text: string): boolean {
  return /^\[Request interrupted by user[^\]]*\]\s*$/.test(text.trim());
}

// A message written mid-turn shows where it was written, but Claude reads it
// only with the next tool result: what Claude says in between was written
// before it had read it (seen 2026-12-06: "Pushed to master" taken for the
// reply to a message it had not read yet). The transcript has it where it
// was read; live, claude says so with a command_lifecycle "started" frame
// carrying the message's uuid, right after the tool result that took it in.
// Move the message there: to the end of what is shown so far.
export function isDeliveryFrame(ev: unknown): ev is { command_uuid: string } {
  const e = ev as { type?: unknown; state?: unknown; command_uuid?: unknown } | null;
  return !!e && e.type === 'command_lifecycle' && e.state === 'started' && typeof e.command_uuid === 'string' && !!e.command_uuid;
}

export function moveToDelivery<M extends { role: string; uuid?: string }>(msgs: readonly M[], uuid: string): readonly M[] {
  const i = msgs.findIndex((m) => m.role === 'user' && m.uuid === uuid);
  if (i < 0 || i === msgs.length - 1) return msgs;
  return [...msgs.slice(0, i), ...msgs.slice(i + 1), msgs[i]];
}

// The messages written mid-turn that Claude has not read yet, by uuid, as the
// server lists them (`unread`; absent from a server before 2026-12-29).
export function parseUnread(v: unknown): ReadonlySet<string> {
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
}
