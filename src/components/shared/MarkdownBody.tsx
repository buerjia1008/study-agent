"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { useMath } from "./math";

const remarkPlugins: any[] = [remarkGfm, remarkMath];
const components: any = {
  a: ({ node, ...props }: any) => <a {...props} target="_blank" rel="noopener noreferrer" />,
};

export default function MarkdownBody({ content }: { content: string }) {
  const normalized = content
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, m) => `\n$$\n${m}\n$$\n`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, m) => `$${m}$`);
  const katex = useMath(normalized);
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={katex ? [katex as any] : undefined} components={components}>
      {normalized}
    </ReactMarkdown>
  );
}
