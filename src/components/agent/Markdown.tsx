"use client";

import React, { memo, useMemo } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { useMath } from "../shared/math";
import { Citation, CopyButton, safeImage } from "./common";

function normalizeMath(source: string): string {
  // Preserve fenced and inline code while normalizing alternative math delimiters.
  return source
    .split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/g)
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, math) => `\n$$\n${math.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]+?)\\\)/g, (_, math) => `$${math.trim()}$`);
    })
    .join("");
}

function nodeText(node: any): string {
  if (!node) return "";
  if (node.type === "text") return node.value || "";
  if (Array.isArray(node.children)) return node.children.map(nodeText).join("");
  return "";
}

type Props = {
  children: string;
  citations?: Citation[];
  onCitation?: (c: Citation) => void;
  onLink?: (url: string) => void;
  className?: string;
};

function MarkdownImpl({ children, citations, onCitation, onLink, className = "" }: Props) {
  const content = useMemo(() => normalizeMath(children || ""), [children]);
  const citationKey = (citations || []).map((c) => c.index).join(",");

  const katex = useMath(content);

  const rehypePlugins = useMemo(() => {
    const valid = new Set(citationKey ? citationKey.split(",").map(Number) : []);
    function citationPlugin() {
      return (tree: any) => {
        if (!valid.size) return;
        const walk = (node: any) => {
          if (!node || !Array.isArray(node.children)) return;
          if (
            node.type === "element" &&
            (["code", "pre", "a", "button", "script", "style"].includes(node.tagName) ||
              (Array.isArray(node.properties?.className) &&
                node.properties.className.some((c: string) => String(c).includes("katex"))))
          ) return;
          const next: any[] = [];
          for (const child of node.children) {
            if (child.type === "text") {
              const value: string = child.value || "";
              const re = /\[(\d+(?:\s*[,，、]\s*\d+)*)\]/g;
              let last = 0;
              let match: RegExpExecArray | null;
              while ((match = re.exec(value))) {
                const nums = match[1].split(/[,，、]/).map((n) => Number(n.trim()));
                if (!nums.every((n) => valid.has(n))) continue;
                if (match.index > last) next.push({ type: "text", value: value.slice(last, match.index) });
                for (const n of nums) {
                  next.push({
                    type: "element",
                    tagName: "a",
                    properties: { href: `#zhixue-citation-${n}`, className: ["ag-cite"] },
                    children: [{ type: "text", value: String(n) }],
                  });
                }
                last = match.index + match[0].length;
              }
              if (last === 0) next.push(child);
              else if (last < value.length) next.push({ type: "text", value: value.slice(last) });
            } else {
              walk(child);
              next.push(child);
            }
          }
          node.children = next;
        };
        walk(tree);
      };
    }
    return (katex ? [katex, citationPlugin] : [citationPlugin]) as any[];
  }, [citationKey, katex]);

  const components = useMemo<any>(
    () => ({
      pre({ node, children }: any) {
        const code = node?.children?.find((c: any) => c.type === "element" && c.tagName === "code");
        const classes = code?.properties?.className || [];
        const langClass = Array.isArray(classes)
          ? classes.find((c: any) => String(c).startsWith("language-"))
          : undefined;
        const lang = langClass ? String(langClass).slice(9) : "";
        const text = nodeText(code || node).replace(/\n$/, "");
        return (
          <div className="ag-code">
            <div className="ag-code-head">
              <span>{lang || "代码"}</span>
              <CopyButton text={text} label="复制代码" />
            </div>
            <pre>{children}</pre>
          </div>
        );
      },
      a({ node, href, children, ...rest }: any) {
        const match = typeof href === "string" ? href.match(/^#zhixue-citation-(\d+)$/) : null;
        if (match) {
          const c = citations?.find((x) => x.index === Number(match[1]));
          if (c) {
            return (
              <button
                type="button"
                className="ag-cite"
                title={`${c.title}${c.page ? ` · 第 ${c.page} 页` : c.loc ? ` · ${c.loc}` : ""}`}
                aria-label={`查看引用 ${c.index}：${c.title}`}
                onClick={() => onCitation?.(c)}
              >
                {c.index}
              </button>
            );
          }
        }
        return (
          <a
            {...rest}
            href={href}
            target={href?.startsWith("#") ? undefined : "_blank"}
            rel="noopener noreferrer"
            onClick={(e) => {
              if (!href || !onLink) return;
              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
              if (/^https?:\/\//i.test(href) || (href.startsWith("/") && !href.startsWith("//"))) {
                e.preventDefault();
                onLink(href);
              }
            }}
          >
            {children}
          </a>
        );
      },
      table({ node, children, ...rest }: any) {
        return (
          <div className="ag-table-wrap">
            <table {...rest}>{children}</table>
          </div>
        );
      },
      img({ node, src, alt }: any) {
        const url = safeImage(typeof src === "string" ? src : "");
        if (!url) return alt ? <span>{alt}</span> : null;
        // eslint-disable-next-line @next/next/no-img-element
        return <img src={url} alt={alt || ""} loading="lazy" />;
      },
    }),
    [citations, onCitation, onLink],
  );

  return (
    <div className={`markdown ag-markdown ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={rehypePlugins}
        components={components}
        urlTransform={(url, key) =>
          key === "src" && safeImage(url).startsWith("data:") ? url : defaultUrlTransform(url)
        }
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownImpl);
export default Markdown;
