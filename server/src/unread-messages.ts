// Model: Session.queue — messages the user wrote into a running turn that
// Claude has not read yet.
//
// Claude reads such a message once every tool call of the step it is in has
// returned. Moving what runs in the foreground to the background when the
// message is written is not enough: calls made together run one after the
// other, so the next one starts in the foreground and holds the turn again
// (seen 2026-12-29: "how is it going?" waited behind a second command for
// minutes). So until the message is read, each further command or subagent
// that settles in the foreground is moved aside too.
//
// claude reports a foreground command (task_started, is_backgrounded false)
// only once it has run for some seconds: short ones still finish in order.
export class UnreadMessages<M = unknown> {
  private items = new Map<string, M>();
  // Tool calls of the turn itself, as opposed to those its subagents make:
  // moving a subagent's own command aside would not free the turn.
  private calls = new Set<string>();

  wrote(uuid: string, message: M) { this.items.set(uuid, message); }

  // Take in one SDK message. read: a message was read (or dropped) just now.
  // moveAside: the tool call that now holds the turn up.
  see(m: any): { read: boolean; moveAside: string | null } {
    const none = { read: false, moveAside: null };
    if (m?.type === 'assistant' && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
      for (const b of m.message.content) if (b?.type === 'tool_use' && typeof b.id === 'string') this.calls.add(b.id);
      return none;
    }
    if (m?.type === 'command_lifecycle' && m.state !== 'queued') {
      return { read: this.items.delete(String(m.command_uuid ?? '')), moveAside: null };
    }
    if (this.items.size > 0 && m?.type === 'system' && m.subtype === 'task_started' && m.is_backgrounded === false && this.calls.has(m.tool_use_id)) {
      return { read: false, moveAside: m.tool_use_id };
    }
    return none;
  }

  // The turn is over (what is left starts the next one) or its process is
  // gone. True when there was something unread.
  clear(): boolean {
    const had = this.items.size > 0;
    this.items.clear();
    this.calls.clear();
    return had;
  }

  uuids(): string[] { return [...this.items.keys()]; }
  entries(): Array<[string, M]> { return [...this.items]; }
}
