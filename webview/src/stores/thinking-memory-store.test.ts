import { describe, expect, it } from 'vitest';
import type { ThinkingMemory, WebviewConfig } from '../../../shared/protocol';
import {
  applyThinkingMemoryConfig,
  useThinkingMemoryStore,
} from './thinking-memory-store';

const config = (byModel: ThinkingMemory): WebviewConfig =>
  ({ thinkingByModel: byModel }) as WebviewConfig;

describe('thinking-memory-store', () => {
  it('holds the map the host echoed', () => {
    applyThinkingMemoryConfig(config({ 'local/a': 'high' }));
    expect(useThinkingMemoryStore.getState().byModel).toEqual({
      'local/a': 'high',
    });
  });

  it('takes an empty map as the answer that nothing is remembered', () => {
    applyThinkingMemoryConfig(config({ 'local/a': 'high' }));
    applyThinkingMemoryConfig(config({}));
    expect(useThinkingMemoryStore.getState().byModel).toEqual({});
  });

  it('leaves the store alone when the echo says the same thing', () => {
    applyThinkingMemoryConfig(config({ 'local/a': 'high', 'local/b': 'low' }));
    const before = useThinkingMemoryStore.getState().byModel;
    // Every connect, restart and unrelated toggle re-echoes the same settings.
    applyThinkingMemoryConfig(config({ 'local/a': 'high', 'local/b': 'low' }));
    expect(useThinkingMemoryStore.getState().byModel).toBe(before);
  });
});
