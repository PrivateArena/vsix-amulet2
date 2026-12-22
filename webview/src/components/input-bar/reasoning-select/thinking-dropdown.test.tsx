import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The picker reaches the host through `apis/actions`, which takes hold of the VS Code API as it is
// imported, and `Menu` pulls in the chat state. The suite has no webview, so hand it inert ones.
vi.stubGlobal('acquireVsCodeApi', () => ({
  postMessage: () => {},
  getState: () => undefined,
  setState: () => {},
}));

const { chat } = vi.hoisted(() => ({
  chat: {} as Record<string, unknown>,
}));
vi.mock('../../../contexts/chat-context', () => ({
  useChatState: () => chat,
  useChatDispatch: () => () => {},
  useReady: () => true,
}));

import type {
  ThinkingLevel,
  ThinkingMemory,
  WebviewConfig,
} from '../../../../../shared/protocol';
import { applyThinkingMemoryConfig } from '../../../stores/thinking-memory-store';

// Imported after the stubs above, which is what `await` at the top level buys: a plain `import` runs
// first and takes hold of the VS Code API before anything can answer for it.
const { ReasoningSelect, thinkingMenuItems } =
  await import('./thinking-dropdown');
const { ThinkingHoverCard } = await import('./thinking-hover-card');

/** Labels of the rendered rows, top of the menu first. */
function labels(
  levels: ThinkingLevel[],
  value: ThinkingLevel | null,
  remembered?: ThinkingLevel,
): string[] {
  return thinkingMenuItems({ levels, value, known: true, remembered }).map(
    (item) => item.label,
  );
}

describe('thinkingMenuItems', () => {
  it('puts the strongest level at the top of a menu that opens upward', () => {
    expect(labels(['off', 'low', 'high'], 'low')).toEqual([
      'High',
      'Low',
      'Off',
    ]);
  });

  it('offers to forget the level this model has, and only then', () => {
    const withMemory = labels(['off', 'low'], 'low', 'low');
    expect(withMemory[0]).toBe('Forget thinking level');
    // The rows a level is chosen from stay the same list, in the same places.
    expect(withMemory.slice(1)).toEqual(['Low', 'Off']);
    expect(labels(['off', 'low'], 'low', undefined)).toEqual(['Low', 'Off']);
  });

  it('keeps a "no level" row for a runtime that reports none', () => {
    // The row is the only place the unset state is named, so it stays, below the real levels.
    expect(labels(['off', 'low'], null)).toEqual(['Low', 'Off', 'Disabled']);
    expect(labels(['off', 'low'], 'low')).toEqual(['Low', 'Off']);
  });
});

describe('the thinking-level trigger', () => {
  const model = { provider: 'local', id: 'mistral-5-nano' };

  /**
   * The hover text of the picker's trigger — the one place the webview says where a level came from.
   *
   * `Menu` wraps its trigger in a `Flyout`, which has a layout effect; SSR says so itself and that is
   * the only complaint this swallows. Anything else React prints is a real failure, so it goes back out.
   */
  function htmlOf(
    thinkingByModel: ThinkingMemory,
    value: ThinkingLevel,
    models: unknown[] = [],
    sessionModel = model,
  ) {
    chat.session = { model: sessionModel };
    chat.thinkingLevel = value;
    chat.thinkingLevels = ['off', 'low', 'high', 'xhigh'];
    chat.models = models;
    // The host echo is what puts the map in front of the picker, so that is what a test drives.
    applyThinkingMemoryConfig({ thinkingByModel } as WebviewConfig);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let html = '';
    try {
      html = renderToStaticMarkup(<ReasoningSelect />);
    } finally {
      const reported = errors.mock.calls.map(([message]) => String(message));
      errors.mockRestore();
      reported
        .filter(
          (message) =>
            !message.startsWith(
              'Warning: useLayoutEffect does nothing on the server',
            ),
        )
        .forEach((message) => console.error(message));
    }
    return html;
  }

  function titleOf(thinkingByModel: ThinkingMemory, value: ThinkingLevel) {
    return htmlOf(thinkingByModel, value).match(/title="([^"]*)"/)?.[1] ?? '';
  }

  it('names the model a remembered level belongs to', () => {
    expect(titleOf({ 'local/mistral-5-nano': 'high' }, 'high')).toContain(
      'remembered for local/mistral-5-nano',
    );
  });

  it('stays quiet about a model the map never mentioned', () => {
    expect(titleOf({ 'local/other-model': 'high' }, 'high')).toBe(
      'Thinking level: High',
    );
  });

  it('does not claim a level the runtime refused, only the one it is on', () => {
    // The map asked for xhigh and pi clamped it: the screen shows high, so say only that.
    expect(titleOf({ 'local/mistral-5-nano': 'xhigh' }, 'high')).toBe(
      'Thinking level: High',
    );
  });

  it('uses model metadata from either the model list or the session state', () => {
    const fullModel = {
      ...model,
      name: 'Mistral 5 Nano',
      reasoning: true,
      samplingParams: { temperature: 0.6 },
    };
    const fromSession = htmlOf({}, 'high', [], fullModel);
    const fromList = htmlOf({}, 'high', [fullModel]);
    expect(fromSession).not.toContain('title=');
    expect(fromList).not.toContain('title=');
    expect(fromSession).toContain('aria-label="Thinking level: High"');
  });
});

describe('the thinking-level hover card', () => {
  it('renders model limits, sampling values, and the remembered model', () => {
    const html = renderToStaticMarkup(
      <ThinkingHoverCard
        model={{
          provider: 'local',
          id: 'mistral-5-nano',
          name: 'Mistral 5 Nano',
          contextWindow: 1_048_576,
          maxTokens: 128_000,
          api: 'openai-completions',
          reasoning: true,
          samplingParams: { temperature: 1, top_p: 1, min_p: 0.005 },
          samplingParamsByThinkingLevel: {
            high: { temperature: 0.6, top_p: 1, min_p: 0.005 },
          },
          thinkingLevelMap: { medium: 'high', xhigh: 'max' },
        }}
        value="high"
        rememberedFor="local/mistral-5-nano"
      />,
    );
    expect(html).toContain('1,048,576');
    expect(html).toContain('128,000 tokens');
    expect(html).toContain('temperature');
    expect(html).toContain('0.6');
    expect(html).toContain('top_p');
    expect(html).toContain('thinking-hover-preset is-current');
    expect(html).not.toContain('thinking-hover-current');
    expect(html).not.toContain('>Current<');
    expect(html).toContain('Provider reasoning map');
    expect(html).toContain('Remembered for local/mistral-5-nano');
  });
});
