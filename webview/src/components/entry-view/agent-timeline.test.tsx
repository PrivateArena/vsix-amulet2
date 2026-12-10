import { renderToStaticMarkup } from 'react-dom/server';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import type { UiMessage } from '../../store';

// Every chat component reaches the host boundary through `apis/actions` (and MdRender through
// `apis/vscode`), and those modules take hold of the VS Code API as they are imported. The suite
// has no webview, so hand it an inert one before the timeline is loaded.
vi.stubGlobal('acquireVsCodeApi', () => ({
  postMessage: () => {},
  getState: () => undefined,
  setState: () => {},
}));

// The timeline's reasoning rows read the shared chat state, and this suite has no provider.
vi.mock('../../contexts/chat-context', () => ({
  useChatState: () => ({
    streaming: false,
    bridge: { available: false },
    tools: {},
    expandSubagent: false,
  }),
  useChatDispatch: () => () => {},
  useReady: () => true,
}));

const { AgentTimeline } = await import('./agent-timeline');

function assistant(over: Partial<UiMessage>): UiMessage {
  return {
    uid: `m_test_${Math.random().toString(36).slice(2)}`,
    role: 'assistant',
    content: [],
    streaming: false,
    ...over,
  };
}

function render(messages: UiMessage[]): string {
  return renderToStaticMarkup(<AgentTimeline messages={messages} tools={{}} />);
}

describe('AgentTimeline — a failed reply', () => {
  beforeEach(() => {
    // Privacy mode is off by default; an error line must not depend on the store's state here.
  });

  it('renders the error of a reply that carried no content', () => {
    // The whole bug: a provider 429 answered before the first token leaves the reply empty,
    // and an empty reply used to render nothing at all.
    const html = render([
      assistant({
        error: { message: '429: {"type":"FreeUsageLimitError"}' },
      }),
    ]);
    expect(html).toContain('tl-error');
    expect(html).toContain('Error:');
    expect(html).toContain('FreeUsageLimitError');
  });

  it('says the TUI’s fallback when the runtime named no error', () => {
    const html = render([assistant({ error: {} })]);
    expect(html).toContain('Unknown error');
  });

  it('keeps the reply text and appends the error after it', () => {
    const html = render([
      assistant({
        content: [{ type: 'text', text: 'part of the answer' }],
        error: { message: 'stream cut' },
      }),
    ]);
    expect(html).toContain('part of the answer');
    const errorAt = html.indexOf('Error:');
    expect(errorAt).toBeGreaterThan(html.indexOf('part of the answer'));
  });

  it('leaves a successful reply without an error line', () => {
    const html = render([
      assistant({ content: [{ type: 'text', text: 'all good' }] }),
    ]);
    expect(html).not.toContain('Error:');
    expect(html).not.toContain('tl-error');
  });
});
