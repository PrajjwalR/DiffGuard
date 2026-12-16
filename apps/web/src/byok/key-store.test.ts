import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiKeyStore } from './key-store';

const credentials = (provider: 'gemini' | 'openai' | 'groq', apiKey: string) => ({
  provider,
  apiKey,
  model: `${provider}-model`,
  models: [],
});

afterEach(() => {
  aiKeyStore.clear();
});

describe('aiKeyStore (ADR-063)', () => {
  it('keeps one key per provider; saving makes it active, replacing keeps one entry', () => {
    aiKeyStore.save(credentials('gemini', 'test-key-a'));
    aiKeyStore.save(credentials('openai', 'test-key-b'));
    aiKeyStore.save(credentials('gemini', 'test-key-c'));
    expect(aiKeyStore.get()).toMatchObject({ provider: 'gemini', apiKey: 'test-key-c' });
    expect(Object.keys(aiKeyStore.state().keys).sort()).toEqual(['gemini', 'openai']);
  });

  it('activates only providers with a key, and changes one provider’s model', () => {
    aiKeyStore.save(credentials('gemini', 'test-key-a'));
    aiKeyStore.activate('groq');
    expect(aiKeyStore.get()?.provider).toBe('gemini');
    aiKeyStore.save(credentials('openai', 'test-key-b'));
    aiKeyStore.setModel('gemini', 'gemini-other');
    aiKeyStore.activate('gemini');
    expect(aiKeyStore.get()).toMatchObject({ provider: 'gemini', model: 'gemini-other' });
  });

  it('removing an inactive key keeps the active one; removing the active one falls back', () => {
    aiKeyStore.save(credentials('gemini', 'test-key-a'));
    aiKeyStore.save(credentials('openai', 'test-key-b'));
    aiKeyStore.remove('gemini');
    expect(aiKeyStore.get()?.provider).toBe('openai');
    aiKeyStore.save(credentials('groq', 'test-key-c'));
    aiKeyStore.remove('groq');
    expect(aiKeyStore.get()?.provider).toBe('openai');
    aiKeyStore.remove('openai');
    expect(aiKeyStore.get()).toBeNull();
  });

  it('notifies subscribers and never touches browser storage', () => {
    const listener = vi.fn();
    const unsubscribe = aiKeyStore.subscribe(listener);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    aiKeyStore.save(credentials('openai', 'test-key-b'));
    aiKeyStore.clear();
    unsubscribe();
    aiKeyStore.save(credentials('openai', 'test-key-b'));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain('test-key-b');
    setItem.mockRestore();
  });
});
