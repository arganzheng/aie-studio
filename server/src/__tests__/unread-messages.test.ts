import { describe, expect, it } from 'vitest';
import { UnreadMessages } from '../unread-messages.js';

const calls = (...ids: string[]) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: ids.map((id) => ({ type: 'tool_use', id })) } });
const started = (id: string, is_backgrounded = false) => ({ type: 'system', subtype: 'task_started', task_id: `t-${id}`, tool_use_id: id, is_backgrounded });
const life = (state: string, command_uuid = 'U') => ({ type: 'command_lifecycle', state, command_uuid });

describe('UnreadMessages', () => {
  it('moves every further command of the step aside until the message is read', () => {
    const u = new UnreadMessages();
    u.see(calls('A'));
    u.see(calls('B', 'C'));
    expect(u.see(started('A')).moveAside).toBeNull(); // nothing written yet
    u.wrote('U', 'hi');
    expect(u.see(life('queued'))).toEqual({ read: false, moveAside: null });
    expect(u.see(started('B')).moveAside).toBe('B');
    expect(u.see(started('C')).moveAside).toBe('C');
    expect(u.see(life('started')).read).toBe(true);
    u.see(calls('D'));
    expect(u.see(started('D')).moveAside).toBeNull();
  });

  it('leaves alone what is in the background already and what a subagent runs', () => {
    const u = new UnreadMessages();
    u.see(calls('A'));
    u.see({ ...calls('S'), parent_tool_use_id: 'A' });
    u.wrote('U', 'hi');
    expect(u.see(started('A', true)).moveAside).toBeNull();
    expect(u.see(started('S')).moveAside).toBeNull();
  });

  it('goes on while another message is unread', () => {
    const u = new UnreadMessages();
    u.see(calls('A'));
    u.wrote('U', 'one');
    u.wrote('V', 'two');
    u.see(life('started', 'U'));
    expect(u.entries()).toEqual([['V', 'two']]);
    expect(u.see(started('A')).moveAside).toBe('A');
  });

  it('a dropped message is no longer waited for, nor one left when the turn ends', () => {
    const u = new UnreadMessages();
    u.wrote('U', 'hi');
    expect(u.see(life('cancelled')).read).toBe(true);
    expect(u.clear()).toBe(false);
    u.wrote('U', 'hi');
    expect(u.clear()).toBe(true);
    expect(u.uuids()).toEqual([]);
  });
});
