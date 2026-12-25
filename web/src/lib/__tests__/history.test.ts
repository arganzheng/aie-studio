import { describe, expect, it } from 'vitest';
import { appendPage, highlightParts, historyAnchor, type HistoryItem, type HistoryPage } from '../history';

const item = (id: number): HistoryItem => ({ id, uuid: `u${id}`, role: 'user', at: id, block: 0, text: '', snippet: '', cut: false, sessionId: 's' });
const page = (ids: number[], next: string | null = null): HistoryPage => ({ items: ids.map(item), sessions: {}, next, importing: null });

describe('historyAnchor', () => {
  it('is the anchor the chat gives the message', () => {
    expect(historyAnchor({ role: 'user', uuid: 'x', block: 0 })).toBe('u:x');
    expect(historyAnchor({ role: 'assistant', uuid: 'x', block: 1 })).toBe('a:x:1');
    expect(historyAnchor({ role: 'auto', uuid: 'x', block: 0 })).toBeNull();
  });
});
describe('highlightParts', () => {
  it('marks every word, whatever the case', () => {
    expect(highlightParts('The Login page 登录页', 'login 登录')).toEqual([
      { text: 'The ', hit: false }, { text: 'Login', hit: true }, { text: ' page ', hit: false }, { text: '登录', hit: true }, { text: '页', hit: false },
    ]);
  });
  it('takes the query literally and prefers the longer word', () => {
    expect(highlightParts('a.b axb', 'a.b').filter((p) => p.hit).map((p) => p.text)).toEqual(['a.b']);
    expect(highlightParts('login', 'log login')).toEqual([{ text: 'login', hit: true }]);
  });
  it('marks nothing without a query', () => { expect(highlightParts('x', '  ')).toEqual([{ text: 'x', hit: false }]); });
});
describe('appendPage', () => {
  it('adds what is not there yet', () => {
    const p = appendPage(page([5, 4], 'c'), page([4, 3]));
    expect(p.items.map((i) => i.id)).toEqual([5, 4, 3]);
    expect(p.next).toBeNull();
  });
});
