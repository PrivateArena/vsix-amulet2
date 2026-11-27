import { describe, expect, it } from 'vitest';
import type { ExtensionUiRequest } from '../../../../../shared/protocol';
import { queuedDialogs } from './dialog-queue';

const request = (id: string): ExtensionUiRequest => ({
  type: 'extension_ui_request',
  id,
  method: 'select',
  title: 'pi-gate: allow this command?',
});

describe('queuedDialogs', () => {
  it('reports every dialog except the one the surface is painting', () => {
    const pending = [request('a'), request('b'), request('c')];
    // The head proves a paint by measuring itself, so reporting it as merely queued would be a lie —
    // and the host trusts the stronger signal, which is the point of keeping it out of this list.
    expect(queuedDialogs(pending)).toEqual(['b', 'c']);
  });

  it('reports nothing while the surface has only the dialog it shows', () => {
    expect(queuedDialogs([request('alone')])).toEqual([]);
    expect(queuedDialogs([])).toEqual([]);
  });
});
