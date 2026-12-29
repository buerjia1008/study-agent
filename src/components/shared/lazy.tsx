"use client";

import { useEffect, useReducer, useState, type ComponentType, type ReactNode } from "react";

export type LazyModule<T> = { get: () => T | undefined; load: () => Promise<T> };

/** Memoized dynamic import; a failed load can be retried. */
export function lazyModule<T>(loader: () => Promise<T>): LazyModule<T> {
  let value: T | undefined;
  let pending: Promise<T> | undefined;
  return {
    get: () => value,
    load: () => (pending ||= loader().then(
      (v) => (value = v),
      (e) => { pending = undefined; throw e; },
    )),
  };
}

function useLoad<T>(mod: LazyModule<T>, wanted: boolean) {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [error, setError] = useState<unknown>(null);
  const value = mod.get();
  useEffect(() => {
    if (!wanted || value) return;
    let alive = true;
    mod.load().then(() => { if (alive) refresh(); }, (e) => { if (alive) setError(e || new Error("加载失败")); });
    return () => { alive = false; };
  }, [mod, wanted, value]);
  return { value, error };
}

/** For optional enhancers: the caller keeps its fallback while loading or after a failure. */
export function useLazy<T>(mod: LazyModule<T>, wanted = true): T | undefined {
  return useLoad(mod, wanted).value;
}

export type LazyView<P> = ComponentType<P> & { preload: () => void; load: () => Promise<unknown> };

/** A preloaded view mounts without a fallback frame; load errors reach the nearest boundary. */
export function lazyView<P extends object>(loader: () => Promise<ComponentType<P>>, fallback: ReactNode): LazyView<P> {
  const mod = lazyModule(loader);
  function View(props: P) {
    const { value: Loaded, error } = useLoad(mod, true);
    if (error && !Loaded) throw error;
    return Loaded ? <Loaded {...props} /> : <>{fallback}</>;
  }
  return Object.assign(View, { load: mod.load, preload: () => { mod.load().catch(() => {}); } }) as LazyView<P>;
}
