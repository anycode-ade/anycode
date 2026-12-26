import { describe, it, expect, vi, afterEach } from 'vitest';
import { markUnfinishedToolCallsCanceled } from '../../hooks/useAgents';
import { DemoSocket } from '../../demoSocket';
import type { AcpMessage, AcpToolCallMessage } from '../../types';

describe('ACP cancellation helpers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('marks only unfinished tool calls as canceled and preserves completed ones', () => {
    const messages: AcpMessage[] = [
      {
        role: 'tool_call',
        id: 'tc-completed',
        name: 'read_file',
        arguments: {},
        status: 'in_progress',
      },
      {
        role: 'tool_result',
        id: 'tc-completed',
        result: { output: 'ok' },
      },
      {
        role: 'tool_call',
        id: 'tc-running',
        name: 'run_command',
        arguments: {},
        status: 'in_progress',
      },
      {
        role: 'tool_call',
        id: 'tc-pending',
        name: 'edit_file',
        arguments: {},
        status: 'pending',
      },
    ];

    const updated = markUnfinishedToolCallsCanceled(messages);
    const completedCall = updated[0] as AcpToolCallMessage;
    const runningCall = updated[2] as AcpToolCallMessage;
    const pendingCall = updated[3] as AcpToolCallMessage;

    expect(completedCall.status).toBe('in_progress');
    expect(runningCall.status).toBe('canceled');
    expect(pendingCall.status).toBe('canceled');
  });

  it('cancels pending demo prompt timers and emits idle prompt_state on acp:cancel', () => {
    vi.useFakeTimers();
    const socket = new DemoSocket();
    const received: Array<{ agent_id: string; item: any }> = [];

    socket.on('acp:message', (event: { agent_id: string; item: any }) => {
      received.push(event);
    });

    socket.emit('acp:start', { agent_id: 'demo-1', agent_name: 'Demo' });
    socket.emit('acp:prompt', { agent_id: 'demo-1', prompt: 'Inspect files' });

    // Let Step 1 (prompt_state: true + user message) fire, then cancel before Step 3/4/5.
    vi.advanceTimersByTime(100);
    expect(received.some((m) => m.item.role === 'prompt_state' && m.item.is_processing === true)).toBe(true);

    let ackResult: any = null;
    socket.emit('acp:cancel', { agent_id: 'demo-1' }, (res: any) => {
      ackResult = res;
    });

    expect(ackResult?.success).toBe(true);
    const countRightAfterCancel = received.length;
    expect(received[received.length - 1].item).toEqual({
      role: 'prompt_state',
      is_processing: false,
    });

    // Advancing past the original 1400ms demo schedule must NOT emit any further messages.
    vi.advanceTimersByTime(2000);
    expect(received.length).toBe(countRightAfterCancel);
  });
});
