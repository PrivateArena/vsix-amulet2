import { beforeEach, describe, expect, it } from 'vitest';
import {
  transcriptJump,
  useTranscriptJumpStore,
} from './transcript-jump-store';

const store = () => useTranscriptJumpStore.getState();

beforeEach(() => {
  // The store is a module singleton, and a scroll handler writes it live: reset the two
  // answers between cases so one test cannot leak its position into the next.
  useTranscriptJumpStore.setState({ hasPrevious: false, atBottom: true });
});

describe('transcript jump state', () => {
  it('starts with nothing to jump to', () => {
    expect(store()).toMatchObject({ hasPrevious: false, atBottom: true });
  });

  it('takes a published flip', () => {
    transcriptJump.publish({ hasPrevious: true, atBottom: false });
    expect(store()).toMatchObject({ hasPrevious: true, atBottom: false });
  });

  it('leaves a field it was not given alone', () => {
    transcriptJump.publish({ hasPrevious: true });
    transcriptJump.publish({ atBottom: false });
    expect(store()).toMatchObject({ hasPrevious: true, atBottom: false });
  });

  it('does not notify a subscriber for a scroll that changed nothing', () => {
    // A scroll event is one per pixel of wheel movement; a subscriber must not repaint on them.
    transcriptJump.publish({ hasPrevious: true });
    let renders = 0;
    const stop = useTranscriptJumpStore.subscribe(() => {
      renders += 1;
    });
    for (let i = 0; i < 40; i += 1)
      transcriptJump.publish({ hasPrevious: true });
    stop();
    expect(renders).toBe(0);
  });

  it('notifies once for a real change', () => {
    let renders = 0;
    const stop = useTranscriptJumpStore.subscribe(() => {
      renders += 1;
    });
    transcriptJump.publish({ hasPrevious: true });
    transcriptJump.publish({ hasPrevious: true });
    stop();
    expect(renders).toBe(1);
  });
});
