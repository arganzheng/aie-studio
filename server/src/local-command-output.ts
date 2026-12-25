// What a slash command Claude Code ran itself (/model, /context …) printed.
// The transcript keeps it as a system record (subtype local_command) whose
// parentUuid is the command's own record; getSessionMessages() does not
// return its content, so the transcript routes read it from the file and send
// it along with the command (model: web.LocalCommandCard).

// command record uuid → the output record's content (tags included).
export function localCommandOutputs(jsonl: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of jsonl.split('\n')) {
    if (!line.includes('"local_command"')) continue;
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (o?.type === 'system' && o.subtype === 'local_command' && typeof o.parentUuid === 'string' && typeof o.content === 'string') {
      out.set(o.parentUuid, o.content);
    }
  }
  return out;
}
