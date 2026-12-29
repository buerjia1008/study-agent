import { lazyModule, useLazy } from "./lazy";

export const mathPlugin = lazyModule(async () => {
  const [m] = await Promise.all([import("rehype-katex"), import("katex/dist/katex.min.css")]);
  return m.default as unknown as (...args: any[]) => any;
});

/** remark-math and rehype-katex only act on `$…$` spans and ```math fences. */
const mayHaveMath = (s: string) => s.includes("$") || /(?:`{3,}|~{3,})\s*math/.test(s);

export function useMath(content: string) {
  const wanted = mayHaveMath(content);
  const plugin = useLazy(mathPlugin, wanted);
  return wanted ? plugin : undefined;
}
