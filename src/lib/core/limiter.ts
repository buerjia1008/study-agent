// FIFO semaphore that caps in-flight upstream model requests.
type Gate = { active: number; queue: (() => void)[] };
const g = globalThis as unknown as { __studyGates?: Map<string, Gate> };
const gates = (g.__studyGates ||= new Map());

export async function acquire(name: string, limit: number, signal?: AbortSignal, maxQueue = Infinity): Promise<() => void> {
  let gate = gates.get(name);
  if (!gate) gates.set(name, (gate = { active: 0, queue: [] }));
  const gt = gate;
  signal?.throwIfAborted();
  if (gt.active < Math.max(1, limit)) gt.active++;
  else {
    if (gt.queue.length >= maxQueue) throw Object.assign(new Error("模型请求排队过多，请稍后再试"), { status: 429, busy: true });
    await new Promise<void>((resolve, reject) => {
      const grant = () => { signal?.removeEventListener("abort", abort); resolve(); };
      const abort = () => {
        const i = gt.queue.indexOf(grant);
        if (i >= 0) gt.queue.splice(i, 1);
        reject(signal!.reason);
      };
      gt.queue.push(grant);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = gt.queue.shift();
    if (next) next(); // hand the slot over directly
    else {
      gt.active--;
      if (!gt.active && gt === gates.get(name)) gates.delete(name);
    }
  };
}
