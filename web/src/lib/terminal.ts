// Model: web.TerminalPanel helpers.

import { reconnectDelay } from './reconnect';

// Same curve as the session panels (lib/reconnect.ts).
export function terminalReconnectDelay(attempt: number): number {
  return reconnectDelay(attempt);
}

// Extra keys for touch devices, whose soft keyboards lack them.
export const TERMINAL_KEYS: ReadonlyArray<{ label: string; seq: string }> = [
  { label: 'Esc', seq: '\x1b' },
  { label: 'Tab', seq: '\t' },
  { label: '^C', seq: '\x03' },
  { label: '^D', seq: '\x04' },
  { label: '^L', seq: '\x0c' },
  { label: '↑', seq: '\x1b[A' },
  { label: '↓', seq: '\x1b[B' },
  { label: '←', seq: '\x1b[D' },
  { label: '→', seq: '\x1b[C' },
];
