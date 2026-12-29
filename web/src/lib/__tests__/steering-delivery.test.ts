import { describe, expect, it } from 'vitest';
import { isDeliveryFrame, moveToDelivery, parseUnread } from '../steering';

type M = { id: string; role: string; uuid?: string };
const ids = (ms: readonly M[]) => ms.map((m) => m.id);

describe('moveToDelivery', () => {
  const msgs: M[] = [
    { id: 'u1', role: 'user', uuid: 'U1' },
    { id: 'a1', role: 'assistant' },
    { id: 'u2', role: 'user', uuid: 'U2' }, // written mid-turn
    { id: 'a2', role: 'assistant' }, // "Pushed to master" — before it was read
    { id: 't1', role: 'tool' }, // the call whose result took it in
  ];
  it('moves a message written mid-turn to where Claude read it', () => {
    expect(ids(moveToDelivery(msgs, 'U2'))).toEqual(['u1', 'a1', 'a2', 't1', 'u2']);
  });
  it('leaves things as they are when it is already last or unknown', () => {
    const last = moveToDelivery(msgs, 'U2');
    expect(moveToDelivery(last, 'U2')).toBe(last);
    expect(moveToDelivery(msgs, 'nope')).toBe(msgs);
  });
  it('moves only user messages', () => {
    expect(moveToDelivery([{ id: 'x', role: 'assistant', uuid: 'U' }, { id: 'y', role: 'tool' }], 'U').map((m) => m.id)).toEqual(['x', 'y']);
  });
});

describe('isDeliveryFrame', () => {
  it('is the "started" frame of a command with its uuid', () => {
    expect(isDeliveryFrame({ type: 'command_lifecycle', state: 'started', command_uuid: 'U2' })).toBe(true);
    expect(isDeliveryFrame({ type: 'command_lifecycle', state: 'queued', command_uuid: 'U2' })).toBe(false);
    expect(isDeliveryFrame({ type: 'command_lifecycle', state: 'completed', command_uuid: 'U2' })).toBe(false);
    expect(isDeliveryFrame({ type: 'command_lifecycle', state: 'started' })).toBe(false);
    expect(isDeliveryFrame({ type: 'assistant' })).toBe(false);
    expect(isDeliveryFrame(null)).toBe(false);
  });
});

describe('parseUnread', () => {
  it('takes the uuids, and nothing from an older server', () => {
    expect([...parseUnread(['U1', 3, 'U2'])]).toEqual(['U1', 'U2']);
    expect(parseUnread(undefined).size).toBe(0);
  });
});
