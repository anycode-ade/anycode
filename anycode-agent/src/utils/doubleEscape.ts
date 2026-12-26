export const DOUBLE_ESCAPE_WINDOW_MS = 500;

export type DoubleEscapeAction = 'ignore' | 'reset' | 'armed' | 'triggered';

export interface DoubleEscapeKeyInput {
  key: string;
  repeat?: boolean;
  defaultPrevented?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export interface DoubleEscapeContext {
  isProcessing: boolean;
  isConnected: boolean;
  hasOpenOverlay: boolean;
}

/**
 * Tracks consecutive Escape presses within a short window to confirm
 * cancelling a streaming agent turn without conflicting with single-Escape
 * dismissals (search bars, popovers, inline quotes, modals).
 */
export class DoubleEscapeTracker {
  private lastEscapeAt: number | null = null;
  private readonly windowMs: number;

  constructor(windowMs: number = DOUBLE_ESCAPE_WINDOW_MS) {
    this.windowMs = windowMs;
  }

  reset(): void {
    this.lastEscapeAt = null;
  }

  isArmed(now: number): boolean {
    return (
      this.lastEscapeAt !== null &&
      now >= this.lastEscapeAt &&
      now - this.lastEscapeAt <= this.windowMs
    );
  }

  handleKeyDown(
    event: DoubleEscapeKeyInput,
    context: DoubleEscapeContext,
    now: number,
  ): DoubleEscapeAction {
    if (event.isComposing || event.keyCode === 229) {
      return 'ignore';
    }

    if (event.key !== 'Escape') {
      if (this.lastEscapeAt !== null) {
        this.reset();
        return 'reset';
      }
      return 'ignore';
    }

    if (event.repeat) {
      return 'ignore';
    }

    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
      this.reset();
      return 'reset';
    }

    if (event.defaultPrevented || context.hasOpenOverlay) {
      this.reset();
      return 'reset';
    }

    if (!context.isProcessing || !context.isConnected) {
      this.reset();
      return 'reset';
    }

    if (this.isArmed(now)) {
      this.reset();
      return 'triggered';
    }

    this.lastEscapeAt = now;
    return 'armed';
  }
}
