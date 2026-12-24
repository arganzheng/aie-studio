import { describe, expect, it } from 'vitest';
import type { SessionDraft } from '../../registry/tabRegistry';
import { createDraftStore, isEmptyDraft } from '../draftStore';

const draft = (over: Partial<SessionDraft> = {}): SessionDraft => ({ text: '', quotes: [], images: [], files: [], model: null, ...over });

describe('draftStore', () => {
  it('gives a tab its own draft back, once', () => {
    const s = createDraftStore();
    s.save('a', draft({ text: 'half a mess' }));
    s.save('b', draft({ text: 'other' }));
    expect(s.take('a')?.text).toBe('half a mess');
    expect(s.take('a')).toBeUndefined();
    expect(s.take('b')?.text).toBe('other');
  });

  it('keeps nothing for an empty input, and forgets the draft it had', () => {
    const s = createDraftStore();
    s.save('a', draft({ text: 'x' }));
    s.save('a', draft({ text: '  \n' }));
    expect(s.take('a')).toBeUndefined();
  });

  it('keeps a draft without text: a picture, a file, a picked model', () => {
    const file = { id: 'f', name: 'a.pdf', size: 1, pct: 100, state: 'ready' as const, path: '/a.pdf' };
    expect(isEmptyDraft(draft({ images: [{ id: 'i' } as never] }))).toBe(false);
    expect(isEmptyDraft(draft({ files: [file] }))).toBe(false);
    expect(isEmptyDraft(draft({ model: 'sonnet' }))).toBe(false);
  });

  it('shows an upload cut short as failed; finished ones stay as they are', () => {
    const s = createDraftStore();
    const ready = { id: '1', name: 'a.pdf', size: 1, pct: 100, state: 'ready' as const, path: '/a.pdf' };
    s.save('a', draft({ files: [ready, { id: '2', name: 'b.pdf', size: 1, pct: 40, state: 'uploading' }] }));
    const files = s.take('a')!.files;
    expect(files[0]).toEqual(ready);
    expect(files[1]).toMatchObject({ state: 'failed' });
  });

  it('drops the oldest draft past the limit', () => {
    const s = createDraftStore(2);
    for (const id of ['a', 'b', 'c']) s.save(id, draft({ text: id }));
    expect(s.take('a')).toBeUndefined();
    expect(s.take('c')?.text).toBe('c');
  });
});
