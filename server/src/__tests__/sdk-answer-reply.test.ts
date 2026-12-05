import { describe, expect, it } from 'vitest';
import { ANSWER_REPLY_NOTE, answerReplyNote } from '../sdk-session.js';

describe('answerReplyNote', () => {
  it('rides along with an answered question form or plan', () => {
    expect(answerReplyNote('AskUserQuestion')).toBe(ANSWER_REPLY_NOTE);
    expect(answerReplyNote('ExitPlanMode')).toBe(ANSWER_REPLY_NOTE);
  });
  it('leaves every other tool alone', () => {
    expect(answerReplyNote('Bash')).toBeNull();
    expect(answerReplyNote('mcp__aie__spawn_child_session')).toBeNull();
    expect(answerReplyNote(undefined)).toBeNull();
  });
});
