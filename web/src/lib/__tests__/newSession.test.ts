import { describe, expect, it } from 'vitest';
import { NO_PROJECT_ID, type Project } from '../../types';
import { newSessionProject } from '../newSession';

const p = (id: string, archived = false): Project => ({ id, name: id, path: `/${id}`, createdAt: 0, ...(archived ? { archived } : {}) });
const none = p(NO_PROJECT_ID);

describe('newSessionProject', () => {
  it('is the one asked for', () => {
    expect(newSessionProject([none, p('a'), p('b')], 'b', 'a')).toBe('b');
    expect(newSessionProject([none, p('a')], NO_PROJECT_ID, 'a')).toBe(NO_PROJECT_ID);
  });
  it('is No Project when that one is archived or gone', () => {
    expect(newSessionProject([none, p('a'), p('b', true)], 'b', 'a')).toBe(NO_PROJECT_ID);
    expect(newSessionProject([none, p('a')], 'gone', 'a')).toBe(NO_PROJECT_ID);
  });
  it('is a listed project when the server has no No Project', () => {
    expect(newSessionProject([p('a'), p('b')], NO_PROJECT_ID, 'b')).toBe('b');
    expect(newSessionProject([p('a'), p('b')], NO_PROJECT_ID, null)).toBe('a');
  });
});
