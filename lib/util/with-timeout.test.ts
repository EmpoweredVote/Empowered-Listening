import { describe, it, expect, vi, afterEach } from 'vitest';
import { withTimeout } from './with-timeout';

afterEach(() => {
  vi.useRealTimers();
});

describe('withTimeout', () => {
  it('passes a prompt result straight through', async () => {
    await expect(withTimeout(Promise.resolve('done'), 1000, 'thing')).resolves.toBe('done');
  });

  it('passes a rejection straight through, unlabelled', async () => {
    const boom = new Error('the real reason');
    await expect(withTimeout(Promise.reject(boom), 1000, 'thing')).rejects.toThrow(
      'the real reason',
    );
  });

  it('rejects with the label once the budget is spent', async () => {
    vi.useFakeTimers();
    const pending = withTimeout(new Promise(() => {}), 5_000, 'worker stop');
    const assertion = expect(pending).rejects.toThrow(/worker stop timed out/);
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
  });

  it('does not leave a timer running after a prompt result', async () => {
    vi.useFakeTimers();
    await withTimeout(Promise.resolve('done'), 60_000, 'thing');
    // A timer left armed would hold a handle for the whole budget.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('swallows a late rejection from the work it stopped waiting for', async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let fail!: (e: Error) => void;
      const work = new Promise<never>((_, reject) => {
        fail = reject;
      });
      const pending = withTimeout(work, 1_000, 'thing');
      const assertion = expect(pending).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(1_000);
      await assertion;

      // The abandoned work fails later; nothing is listening, and that must
      // not take the process down.
      fail(new Error('late failure'));
      await vi.advanceTimersByTimeAsync(10);
      await Promise.resolve();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
