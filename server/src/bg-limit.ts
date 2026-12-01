// A background command that has run this long is taken for something that
// never ends (a dev server): from then on it no longer holds anything back.
export const BACKGROUND_COMMAND_LIMIT_MS = 2 * 60 * 60_000;
