import type { Readable } from "node:stream";

/**
 * Stopping without cutting work in half. During an update the old process is
 * told to drain: it takes no new background work, finishes what it is doing
 * (an email being sent or stored) and closes its live connections, so nothing
 * is lost or sent twice.
 *
 * State lives on globalThis because Next.js bundles routes separately.
 */
interface DrainState {
  draining: boolean;
  active: number;
  hooks: Set<() => void>;
}

const globalForDrain = globalThis as unknown as { __zinqDrain?: DrainState };

function state(): DrainState {
  return (globalForDrain.__zinqDrain ??= { draining: false, active: 0, hooks: new Set() });
}

/** Loops that claim work check this before taking the next item. */
export function isDraining(): boolean {
  return state().draining;
}

/** Marks a piece of work as running; call the result once it is finished. */
export function beginWork(): () => void {
  const s = state();
  s.active++;
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    s.active--;
  };
}

export function trackWork<T>(work: Promise<T>): Promise<T> {
  return work.finally(beginWork());
}

/** Runs when draining starts (at once if it already has). Returns a function that removes it. */
export function onDrain(hook: () => void): () => void {
  const s = state();
  if (s.draining) {
    hook();
    return () => {};
  }
  s.hooks.add(hook);
  return () => s.hooks.delete(hook);
}

/** Stops new work and waits for running work. False when some was still running at the limit. */
export async function drain(limitMs: number): Promise<boolean> {
  const s = state();
  if (!s.draining) {
    s.draining = true;
    for (const hook of [...s.hooks]) {
      try {
        hook();
      } catch (err) {
        console.error("[Zinq] drain step failed:", err);
      }
    }
    s.hooks.clear();
  }
  const deadline = Date.now() + limitMs;
  while (s.active > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return s.active === 0;
}

/**
 * Counts one incoming message as running work until the SMTP reply is given,
 * or until the client hangs up before the message is complete.
 */
export function trackDelivery<A extends unknown[]>(
  stream: Readable,
  callback: (...args: A) => void
): (...args: A) => void {
  const finish = beginWork();
  let complete = false;
  stream.once("end", () => {
    complete = true;
  });
  stream.once("close", () => {
    if (!complete) finish();
  });
  return (...args: A) => {
    finish();
    callback(...args);
  };
}
