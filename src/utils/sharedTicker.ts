/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

type TickerCallback = () => void;

class SharedTicker {
  private listeners = new Map<number, Set<TickerCallback>>();
  private timerId: number | null = null;
  private counter = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this.stop();
        } else {
          this.start();
        }
      });
      if (!document.hidden) {
        this.start();
      }
    }
  }

  private start() {
    if (this.timerId !== null || typeof window === 'undefined') return;
    if (document.hidden) return;
    this.timerId = window.setInterval(() => {
      if (document.hidden) {
        this.stop();
        return;
      }
      this.counter++;
      for (const [interval, cbs] of this.listeners.entries()) {
        if (this.counter % (interval / 1000) === 0) {
          for (const cb of cbs) {
            try {
              cb();
            } catch {
              // Ignore callback errors
            }
          }
        }
      }
    }, 1000);
  }

  private stop() {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  public subscribe(intervalMs: number, cb: TickerCallback): () => void {
    const normInterval = Math.max(1000, Math.round(intervalMs / 1000) * 1000);
    if (!this.listeners.has(normInterval)) {
      this.listeners.set(normInterval, new Set());
    }
    this.listeners.get(normInterval)!.add(cb);
    if (this.timerId === null && typeof document !== 'undefined' && !document.hidden) {
      this.start();
    }
    return () => {
      const set = this.listeners.get(normInterval);
      if (set) {
        set.delete(cb);
        if (set.size === 0) {
          this.listeners.delete(normInterval);
        }
      }
    };
  }
}

export const sharedTicker = new SharedTicker();
