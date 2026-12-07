import { describe, expect, it } from 'vitest';
import { escapeOwnerOf } from './composer-escape';

describe('escapeOwnerOf', () => {
  it('keeps the shortcut the placeholder promises on an empty draft', () => {
    expect(escapeOwnerOf({ streaming: true, draft: '' })).toBe('run');
    // Whitespace is not a draft: the field reads as empty, and stopping the run is what was asked.
    expect(escapeOwnerOf({ streaming: true, draft: '   \n' })).toBe('run');
  });

  it('gives the key to a draft in progress, which is the whole point', () => {
    // The reported gesture: preparing `/code …` while the agent works must not end the turn.
    expect(escapeOwnerOf({ streaming: true, draft: '/code' })).toBe('draft');
    expect(
      escapeOwnerOf({ streaming: true, draft: 'and then run the tests' }),
    ).toBe('draft');
    // A command still being typed is text with the same claim on the key as prose.
    expect(escapeOwnerOf({ streaming: true, draft: '/clear ' })).toBe('draft');
  });

  it('never hands the key to a run that is not running', () => {
    expect(escapeOwnerOf({ streaming: false, draft: '' })).toBe('draft');
    expect(escapeOwnerOf({ streaming: false, draft: '/code' })).toBe('draft');
  });
});
