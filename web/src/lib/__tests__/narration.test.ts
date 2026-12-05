import { describe, expect, it } from 'vitest';
import { isNarration, signatureKind } from '../narration';

// Heads of real signatures (the rest cut off).
const NARRATION = 'CAQS+QcKEQgUGAI4AUIJbmFycmF0aW9uEgw3j/wWn8HyKKVJ5FwaDN+nQialWnTncw5QRyIwFPBj2Mvnd/bWiJtch6tQb0nCDUUp';
const THINKING = 'CAQSrggKEAgUGAI4AUIIdGhpbmtpbmcSDGecStYrQyuFFHP0RxoMSJPz+FW0SCrJ/HWNIjDQoi2W8DSP5U+AD9zAiErXoVf1uufd';

describe('narration', () => {
  it('reads the kind from the signature', () => {
    expect(signatureKind(NARRATION)).toBe('narration');
    expect(signatureKind(THINKING)).toBe('thinking');
    expect(signatureKind('')).toBeNull();
    expect(signatureKind('not base64 at all!!')).toBeNull();
    expect(signatureKind(undefined)).toBeNull();
  });
  it('takes a narration block with text for something said', () => {
    expect(isNarration({ type: 'thinking', thinking: '改成两栏对比页。', signature: NARRATION })).toBe(true);
  });
  it('leaves ordinary thinking, empty narration and other blocks alone', () => {
    expect(isNarration({ type: 'thinking', thinking: 'Let me check the file.', signature: THINKING })).toBe(false);
    expect(isNarration({ type: 'thinking', thinking: '', signature: NARRATION })).toBe(false);
    expect(isNarration({ type: 'thinking', thinking: 'x' })).toBe(false);
    expect(isNarration({ type: 'redacted_thinking', signature: NARRATION })).toBe(false);
    expect(isNarration(null)).toBe(false);
  });
});
