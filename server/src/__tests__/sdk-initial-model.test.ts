import { describe, expect, it } from 'vitest';
import { initialModelOf, resolveInitialModel } from '../sdk-session.js';

const catalog = [
  { value: 'default', resolvedModel: 'claude-opus-5-5' },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5' },
  { value: 'claude-opus-5', resolvedModel: 'claude-opus-5' },
  { value: 'legacy' },
];

describe('resolveInitialModel', () => {
  it('resolves the default when nothing was requested', () => {
    expect(resolveInitialModel(catalog, '')).toBe('claude-opus-5-5');
    expect(resolveInitialModel(catalog, '  ')).toBe('claude-opus-5-5');
  });
  it('resolves a requested alias to its concrete model', () => {
    expect(resolveInitialModel(catalog, 'sonnet')).toBe('claude-sonnet-5-5');
    expect(resolveInitialModel(catalog, 'claude-opus-5')).toBe('claude-opus-5');
  });
  it('keeps a requested model the catalog does not resolve or know', () => {
    expect(resolveInitialModel(catalog, 'legacy')).toBe('legacy');
    expect(resolveInitialModel(catalog, 'claude-custom-1')).toBe('claude-custom-1');
  });
  it('is null when the default cannot be worked out', () => {
    expect(resolveInitialModel([], '')).toBeNull();
    expect(resolveInitialModel([{ value: 'default' }], '')).toBeNull();
  });
});

describe('initialModelOf', () => {
  it('shows the model a resumed session last ran, not the default', () => {
    expect(initialModelOf(catalog, '', 'claude-fable-5-2')).toBe('claude-fable-5-2');
  });
  it('falls back to the catalog when the session never answered', () => {
    expect(initialModelOf(catalog, '', null)).toBe('claude-opus-5-5');
  });
  it('lets an explicit request win over the transcript', () => {
    expect(initialModelOf(catalog, 'sonnet', 'claude-fable-5-2')).toBe('claude-sonnet-5-5');
  });
});
