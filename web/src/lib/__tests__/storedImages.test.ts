import { describe, expect, it } from 'vitest';
import { imagePlace, inlineStoredImages, storedImageUrl } from '../storedImages';

const url = '/api/projects/p1/sdk-sessions/s-1/images/u-1/0.1?size=1280x960';

describe('stored images', () => {
  it('takes addresses on this server only', () => {
    expect(storedImageUrl({ type: 'url', url })).toBe(url);
    expect(storedImageUrl({ type: 'url', url: 'https://x.test/a.png' })).toBeNull();
    expect(storedImageUrl({ type: 'base64', data: 'A' })).toBeNull();
  });

  it('keeps the place the image will take', () => {
    expect(imagePlace(url)).toEqual({ width: 640, aspectRatio: '1280 / 960' });
    expect(imagePlace('/api/x?size=100x50')?.width).toBe(100);
    expect(imagePlace('/api/x?size=100x960')?.width).toBe(50);
    expect(imagePlace('data:image/png;base64,AA')).toBeUndefined();
  });

  it('puts the data into an exported document', async () => {
    const out = await inlineStoredImages(`![](${url}) <img src="${url}"> https://x.test/a.png`, async () => 'data:D');
    expect(out).toBe('![](data:D) <img src="data:D"> https://x.test/a.png');
  });
});
