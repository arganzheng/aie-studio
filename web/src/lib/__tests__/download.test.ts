import { describe, expect, it } from 'vitest';
import { downloadUrl } from '../download';

describe('downloadUrl', () => {
  it('asks for the file as a download, whatever is in its name', () => {
    expect(downloadUrl('p1', 'docs/a b&c.md')).toBe('/api/fs/file?project=p1&path=docs%2Fa%20b%26c.md&download=1');
  });
});
