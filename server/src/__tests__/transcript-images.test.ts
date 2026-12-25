import { describe, expect, it } from 'vitest';
import { imageAt, imageSize, linkImages } from '../transcript-images.js';

const png = Buffer.alloc(24);
png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(800, 16); png.writeUInt32BE(600, 20);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xc0, 0, 11, 8, 0, 50, 0, 100, 3, 0, 0]);
const image = (data: Buffer, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data: data.toString('base64') } });

describe('transcript images', () => {
  it('reads sizes', () => {
    expect(imageSize(png)).toEqual({ width: 800, height: 600 });
    expect(imageSize(jpeg)).toEqual({ width: 100, height: 50 });
    expect(imageSize(Buffer.from('nope'))).toBeNull();
  });

  it('links pasted and returned images, and finds them again', () => {
    const message = { content: [{ type: 'text', text: 'see' }, image(png), { type: 'tool_result', content: [{ type: 'text', text: 'x' }, image(jpeg, 'image/jpeg')] }] };
    const out = linkImages(message, (at) => `/i/${at}`);
    expect(out.content[1].source).toEqual({ type: 'url', url: '/i/1?size=800x600', media_type: 'image/png' });
    expect(out.content[2].content[1].source.url).toBe('/i/2.1?size=100x50');
    expect(message.content[1]).toEqual(image(png));
    expect(imageAt(message, '1')?.data.equals(png)).toBe(true);
    expect(imageAt(message, '2.1')?.mediaType).toBe('image/jpeg');
    for (const at of ['0', '1.0', '9', 'x', '../1']) expect(imageAt(message, at)).toBeNull();
  });

  it('never serves a type a browser could run', () => {
    const message = { content: [image(png, 'image/svg+xml')] };
    expect(imageAt(message, '0')).toBeNull();
    expect(linkImages(message, () => 'u')).toEqual(message);
  });
});
