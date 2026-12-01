import { describe, expect, it } from 'vitest';
import { parseLostWork } from '../lostWork';

describe('parseLostWork', () => {
  it('keeps what is for the reader', () => {
    expect(parseLostWork('[Background work interrupted]\n\nThe server was restarted:\n\n- build (command)\n\n(Sent automatically by aie-studio; x) First check.')).toEqual({ body: 'The server was restarted:\n\n- build (command)' });
  });
  it('is nothing else', () => expect(parseLostWork('hello [Background work interrupted]')).toBeNull());
});
