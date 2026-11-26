import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { JumpControlsView, type JumpControlsViewProps } from './jump-controls';

function render(over: Partial<JumpControlsViewProps> = {}): string {
  return renderToStaticMarkup(
    <JumpControlsView
      revealed={false}
      showUp
      showDown={false}
      onPreviousPrompt={() => {}}
      onTop={() => {}}
      onBottom={() => {}}
      {...over}
    />,
  );
}

describe('JumpControls', () => {
  it('names each button the id it carries', () => {
    const html = render({ showUp: true, showDown: true });
    expect(html).toContain('id="jump-to-previous-prompt"');
    expect(html).toContain('aria-label="Jump to previous prompt"');
    expect(html).toContain('id="jump-to-bottom"');
    expect(html).toContain('aria-label="Jump to bottom"');
  });

  it('stacks the up button over the down one', () => {
    // The pair reads as a column: the mock, and the corner it sits in, both say so.
    const html = render({ showUp: true, showDown: true });
    expect(html.indexOf('jump-to-previous-prompt')).toBeLessThan(
      html.indexOf('jump-to-bottom'),
    );
  });

  it('stays invisible to the pointer until it is revealed', () => {
    expect(render({ revealed: false })).toContain('class="jump-controls"');
    expect(render({ revealed: true })).toContain('jump-controls is-revealed');
  });

  it('offers up only while there is a prompt above, and down only while there is more below', () => {
    expect(render({ showUp: true, showDown: true })).toContain('id="jump-to-');
    // Nothing above the view: no up button at all, so the corner holds no dead control.
    const upOnly = render({ showUp: true, showDown: false });
    expect(upOnly).toContain('jump-to-previous-prompt');
    expect(upOnly).not.toContain('jump-to-bottom');
    const downOnly = render({ showUp: false, showDown: true });
    expect(downOnly).toContain('jump-to-bottom');
    expect(downOnly).not.toContain('jump-to-previous-prompt');
  });
});
