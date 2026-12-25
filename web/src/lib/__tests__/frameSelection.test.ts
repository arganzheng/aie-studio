import { describe, expect, it } from 'vitest';
import { barPoint, pageSource } from '../frameSelection';

describe('barPoint', () => {
  const frame = { left: 900, top: 80, right: 1400, bottom: 880 };
  it('sits under the selection, in window coordinates', () => {
    expect(barPoint(frame, { left: 100, top: 300, right: 200, bottom: 320 }, 40)).toEqual({ x: 1050, y: 406 });
  });
  it("leaves room for the page's own toolbar near the top", () => {
    expect(barPoint(frame, { left: 100, top: 50, right: 200, bottom: 70 }, 40)).toEqual({ x: 1050, y: 208 });
  });
  it('stays inside the frame when the selection runs past its bottom', () => {
    expect(barPoint(frame, { left: 0, top: 200, right: 500, bottom: 2000 }, 40)!.y).toBe(80 + 800 - 44);
  });
  it('is null when the selection is scrolled away', () => {
    expect(barPoint(frame, { left: 0, top: -50, right: 10, bottom: -20 }, 40)).toBeNull();
    expect(barPoint(frame, { left: 0, top: 800, right: 10, bottom: 820 }, 40)).toBeNull();
  });
});

describe('pageSource', () => {
  it('names the page without its hash, on one line', () => {
    expect(pageSource(4761, '/a.html?x=1#top')).toBe('http://localhost:4761/a.html?x=1');
    expect(pageSource(4761, '/a`b\nc')).toBe('http://localhost:4761/a%60b%20c');
  });
});
