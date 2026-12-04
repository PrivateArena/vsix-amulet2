import { describe, expect, it } from 'vitest';
import type { WebviewConfig } from '../../../shared/protocol';
import {
  applySubagentExpandConfig,
  useSubagentExpandStore,
} from './subagent-expand-store';

const config = (over: Partial<WebviewConfig> = {}): WebviewConfig =>
  ({ expandSubagent: false, ...over }) as WebviewConfig;

describe('the subagent expansion switch', () => {
  it('ships folded, which is the behaviour that predates it', () => {
    expect(useSubagentExpandStore.getState().expanded).toBe(false);
  });

  it('follows the host, in both directions', () => {
    applySubagentExpandConfig(config({ expandSubagent: true }));
    expect(useSubagentExpandStore.getState().expanded).toBe(true);
    applySubagentExpandConfig(config());
    expect(useSubagentExpandStore.getState().expanded).toBe(false);
  });

  it('ignores a config push that changed nothing', () => {
    // `config` arrives on every reconnect and on every sibling setting's change, and a store that wrote each time
    // would repaint every open subagent card because the menu ticked a different switch.
    applySubagentExpandConfig(config({ expandSubagent: true }));
    let writes = 0;
    const off = useSubagentExpandStore.subscribe(() => writes++);
    applySubagentExpandConfig(config({ expandSubagent: true }));
    applySubagentExpandConfig(config({ expandSubagent: true }));
    off();
    expect(writes).toBe(0);
  });
});
