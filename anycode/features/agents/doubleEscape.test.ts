import { describe, it, expect } from 'vitest';
import {
  DoubleEscapeTracker,
  DOUBLE_ESCAPE_WINDOW_MS,
  type DoubleEscapeContext,
} from 'anycode-agent';

const streamingContext: DoubleEscapeContext = {
  isProcessing: true,
  isConnected: true,
  hasOpenOverlay: false,
};

describe('DoubleEscapeTracker', () => {
  it('arms on first Escape and triggers cancel on second Escape within window', () => {
    const tracker = new DoubleEscapeTracker(DOUBLE_ESCAPE_WINDOW_MS);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1000)).toBe('armed');
    expect(tracker.isArmed(1200)).toBe(true);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1350)).toBe('triggered');
    expect(tracker.isArmed(1350)).toBe(false);
  });

  it('triggers at the exact window boundary and re-arms after window expires', () => {
    const tracker = new DoubleEscapeTracker(500);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1000)).toBe('armed');
    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1500)).toBe('triggered');

    // Past window (>500ms) only re-arms without triggering cancel
    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 2000)).toBe('armed');
    expect(tracker.isArmed(2501)).toBe(false);
    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 2501)).toBe('armed');
  });

  it('does not arm or cancel when Escape was already consumed by a child dismissal (search/popover/quote)', () => {
    const tracker = new DoubleEscapeTracker(500);

    // Single Escape handled by popover / inline quote / queue edit
    expect(
      tracker.handleKeyDown({ key: 'Escape', defaultPrevented: true }, streamingContext, 1000),
    ).toBe('reset');
    expect(tracker.isArmed(1000)).toBe(false);

    // An immediate second Escape right after closing an overlay only arms; it must not cancel yet
    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1150)).toBe('armed');
    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1300)).toBe('triggered');
  });

  it('resets armed state when an overlay/modal is open', () => {
    const tracker = new DoubleEscapeTracker(500);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1000)).toBe('armed');
    expect(
      tracker.handleKeyDown(
        { key: 'Escape' },
        { ...streamingContext, hasOpenOverlay: true },
        1100,
      ),
    ).toBe('reset');
    expect(tracker.isArmed(1100)).toBe(false);
  });

  it('resets when any non-Escape key is pressed between two Escapes', () => {
    const tracker = new DoubleEscapeTracker(500);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1000)).toBe('armed');
    expect(tracker.handleKeyDown({ key: 'a' }, streamingContext, 1100)).toBe('reset');
    expect(tracker.isArmed(1100)).toBe(false);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1200)).toBe('armed');
  });

  it('ignores key auto-repeat so holding Escape cannot trigger cancel', () => {
    const tracker = new DoubleEscapeTracker(500);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1000)).toBe('armed');
    expect(
      tracker.handleKeyDown({ key: 'Escape', repeat: true }, streamingContext, 1100),
    ).toBe('ignore');
    expect(tracker.isArmed(1100)).toBe(true);
  });

  it('ignores IME composition events and resets on modified Escape', () => {
    const tracker = new DoubleEscapeTracker(500);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1000)).toBe('armed');
    expect(
      tracker.handleKeyDown({ key: 'Escape', isComposing: true }, streamingContext, 1050),
    ).toBe('ignore');
    expect(
      tracker.handleKeyDown({ key: 'Escape', keyCode: 229 }, streamingContext, 1060),
    ).toBe('ignore');

    expect(
      tracker.handleKeyDown({ key: 'Escape', shiftKey: true }, streamingContext, 1100),
    ).toBe('reset');
    expect(tracker.isArmed(1100)).toBe(false);
  });

  it('does not arm or trigger when idle or disconnected', () => {
    const tracker = new DoubleEscapeTracker(500);

    expect(
      tracker.handleKeyDown(
        { key: 'Escape' },
        { isProcessing: false, isConnected: true, hasOpenOverlay: false },
        1000,
      ),
    ).toBe('reset');
    expect(
      tracker.handleKeyDown(
        { key: 'Escape' },
        { isProcessing: true, isConnected: false, hasOpenOverlay: false },
        1100,
      ),
    ).toBe('reset');
  });

  it('clears armed state on explicit reset() and handles backwards clock skew safely', () => {
    const tracker = new DoubleEscapeTracker(500);

    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1000)).toBe('armed');
    tracker.reset();
    expect(tracker.isArmed(1100)).toBe(false);
    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 1100)).toBe('armed');

    // Backwards timestamp must not falsely trigger cancel
    expect(tracker.isArmed(900)).toBe(false);
    expect(tracker.handleKeyDown({ key: 'Escape' }, streamingContext, 900)).toBe('armed');
  });
});
