import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell,
  WidthType, ExternalHyperlink, BorderStyle,
} from "docx";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { escapeHtml } from "./network";

type Style = { bold?: boolean; italics?: boolean; strike?: boolean; code?: boolean };

function plain(n: any): string {
  if (!n) return "";
  if (typeof n.value === "string") return n.value;
  if (n.type === "break") return "\n";
  return (n.children || []).map(plain).join("");
}

function runs(n: any, style: Style = {}): any[] {
  if (!n) return [];
  switch (n.type) {
    case "text":
      return [new TextRun({
        text: n.value, bold: style.bold, italics: style.italics, strike: style.strike,
        ...(style.code ? { font: "Consolas" } : {}),
      })];
    case "strong":
      return (n.children || []).flatMap((c: any) => runs(c, { ...style, bold: true }));
    case "emphasis":
      return (n.children || []).flatMap((c: any) => runs(c, { ...style, italics: true }));
    case "delete":
      return (n.children || []).flatMap((c: any) => runs(c, { ...style, strike: true }));
    case "inlineCode":
      return [new TextRun({ text: n.value, font: "Consolas", bold: style.bold })];
    case "break":
      return [new TextRun({ break: 1 })];
    case "link": {
      const inner = (n.children || []).flatMap((c: any) => runs(c, style));
      if (/^https?:\/\//i.test(n.url || "")) {
        return [new ExternalHyperlink({
          link: n.url,
          children: [new TextRun({ text: plain(n), color: "2563EB", underline: {} })],
        })];
      }
      return inner;
    }
    case "image":
      return [new TextRun({ text: n.alt || "" })];
    default:
      return (n.children || []).flatMap((c: any) => runs(c, style));
  }
}

export async function markdownToDocx(title: string, markdown: string): Promise<Buffer> {
  const tree: any = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  const out: any[] = [];
  const headings = [
    HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3,
    HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6,
  ];

  const first = tree.children?.[0];
  if (!(first?.type === "heading" && plain(first).trim() === title.trim())) {
    out.push(new Paragraph({ text: title, heading: HeadingLevel.TITLE, spacing: { after: 240 } }));
  }

  const block = (n: any, depth = 0, prefix?: string) => {
    switch (n.type) {
      case "heading":
        out.push(new Paragraph({
          heading: headings[Math.min(5, Math.max(0, n.depth - 1))],
          children: runs(n),
          spacing: { before: 240, after: 120 },
        }));
        break;
      case "paragraph":
        out.push(new Paragraph({
          children: [...(prefix ? [new TextRun(prefix)] : []), ...runs(n)],
          spacing: { after: 120, line: 320 },
          ...(depth ? { indent: { left: 360 * depth } } : {}),
        }));
        break;
      case "list":
        (n.children || []).forEach((item: any, i: number) => {
          const marker = n.ordered ? `${(n.start || 1) + i}. ` : "• ";
          const checked = typeof item.checked === "boolean" ? (item.checked ? "☑ " : "☐ ") : "";
          let firstChild = true;
          for (const c of item.children || []) {
            if (firstChild && c.type === "paragraph") {
              block(c, depth + 1, marker + checked);
            } else {
              if (firstChild) out.push(new Paragraph({ text: marker + checked, indent: { left: 360 * (depth + 1) } }));
              block(c, depth + 1);
            }
            firstChild = false;
          }
        });
        break;
      case "blockquote":
        for (const c of n.children || []) {
          out.push(new Paragraph({
            children: c.type === "paragraph" ? runs(c, { italics: true }) : [new TextRun(plain(c))],
            indent: { left: 480 },
            border: { left: { style: BorderStyle.SINGLE, size: 8, color: "CBD5E1", space: 8 } },
            spacing: { after: 120 },
          }));
        }
        break;
      case "code":
        for (const line of String(n.value || "").split("\n")) {
          out.push(new Paragraph({
            children: [new TextRun({ text: line || " ", font: "Consolas", size: 20 })],
            shading: { fill: "F3F4F6" },
            spacing: { after: 0 },
          }));
        }
        out.push(new Paragraph({ text: "" }));
        break;
      case "table": {
        const rows = (n.children || []).map((r: any, ri: number) => new TableRow({
          tableHeader: ri === 0,
          children: (r.children || []).map((c: any) => new TableCell({
            children: [new Paragraph({ children: runs(c, { bold: ri === 0 }) })],
            ...(ri === 0 ? { shading: { fill: "EFF6FF" } } : {}),
            margins: { top: 80, bottom: 80, left: 100, right: 100 },
          })),
        }));
        if (rows.length) {
          out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
          out.push(new Paragraph({ text: "" }));
        }
        break;
      }
      case "thematicBreak":
        out.push(new Paragraph({
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "CBD5E1", space: 1 } },
          text: "",
        }));
        break;
      case "html":
        out.push(new Paragraph({ text: String(n.value || "").replace(/<[^>]+>/g, "") }));
        break;
      default:
        for (const c of n.children || []) block(c, depth);
    }
  };
  for (const n of tree.children || []) block(n);

  const doc = new Document({
    creator: "智学 Study Agent",
    title,
    styles: {
      default: {
        document: { run: { font: { ascii: "Calibri", eastAsia: "Microsoft YaHei", hAnsi: "Calibri" }, size: 22 } },
      },
    },
    sections: [{ children: out }],
  });
  return Packer.toBuffer(doc);
}

export type MindNode = { label: string; children?: MindNode[] };

export function mindFromMarkdown(title: string, markdown: string): MindNode {
  const root: MindNode = { label: title, children: [] };
  const stack: { level: number; node: MindNode }[] = [{ level: -1, node: root }];
  let count = 0;
  for (const raw of markdown.split(/\r?\n/)) {
    if (!raw.trim() || count >= 100) continue;
    const h = /^(#{1,6})\s+(.+)$/.exec(raw);
    const li = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(raw);
    let level: number;
    let label: string;
    if (h) {
      level = h[1].length * 2 - 2;
      label = h[2];
    } else if (li) {
      const indent = li[1].replace(/\t/g, "  ").length;
      const heading = [...stack].reverse().find((s) => s.level >= 0 && (s as any).heading);
      level = (heading ? heading.level + 1 : 0) + Math.floor(indent / 2);
      label = li[2];
    } else {
      continue;
    }
    label = label.replace(/[*_`]/g, "").trim();
    if (h && h[1].length === 1 && label === title) continue;
    while (stack.length > 1 && stack[stack.length - 1].level >= level) stack.pop();
    const node: MindNode = { label, children: [] };
    stack[stack.length - 1].node.children!.push(node);
    const entry: any = { level, node, heading: Boolean(h) };
    stack.push(entry);
    count++;
  }
  return root;
}

export function mindMarkdown(node: MindNode, depth = 0): string {
  const line = depth === 0 ? `# ${node.label}` : `${"  ".repeat(depth - 1)}- ${node.label}`;
  return [line, ...(node.children || []).map((c) => mindMarkdown(c, depth + 1))].join(depth === 0 ? "\n\n" : "\n");
}

const palette = ["#2563eb", "#0f766e", "#7c3aed", "#c2410c", "#be185d", "#0369a1", "#4d7c0f"];

function textWidth(s: string) {
  let w = 0;
  for (const ch of s) w += /[\u0000-\u00ff]/.test(ch) ? 8 : 15;
  return w;
}
function shorten(s: string, max = 24) {
  const chars = [...s.replace(/\s+/g, " ")];
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : chars.join("");
}

export function mindSvg(root: MindNode): string {
  type P = { node: MindNode; depth: number; x: number; y: number; w: number; color: string; parent?: P };
  const nodes: P[] = [];
  let leaf = 0;
  const visit = (node: MindNode, depth: number, parent?: P, branch = 0) => {
    if (nodes.length >= 120 || depth > 8) return;
    const p: P = { node, depth, x: 0, y: 0, w: Math.max(90, textWidth(shorten(node.label)) + 32), color: depth === 0 ? "#1e3a8a" : palette[branch % palette.length], parent };
    nodes.push(p);
    const before = nodes.length;
    (node.children || []).forEach((c, i) => visit(c, depth + 1, p, depth === 0 ? i : branch));
    const kids = nodes.slice(before).filter((n) => n.parent === p);
    if (kids.length) p.y = (kids[0].y + kids[kids.length - 1].y) / 2;
    else p.y = 70 + leaf++ * 58;
  };
  visit(root, 0);
  const maxDepth = Math.max(...nodes.map((n) => n.depth));
  const widths: number[] = [];
  for (let d = 0; d <= maxDepth; d++) widths[d] = Math.max(...nodes.filter((n) => n.depth === d).map((n) => n.w));
  const xs: number[] = [30];
  for (let d = 1; d <= maxDepth; d++) xs[d] = xs[d - 1] + widths[d - 1] + 70;
  for (const n of nodes) n.x = xs[n.depth];
  const width = xs[maxDepth] + widths[maxDepth] + 30;
  const height = Math.max(140, ...nodes.map((n) => n.y + 50));
  const edges = nodes.filter((n) => n.parent).map((n) => {
    const p = n.parent!;
    const x1 = p.x + p.w, x2 = n.x, mid = (x1 + x2) / 2;
    return `<path d="M${x1},${n.parent!.y} C${mid},${p.y} ${mid},${n.y} ${x2},${n.y}" fill="none" stroke="${n.color}" stroke-width="2" opacity=".55"/>`;
  }).join("");
  const boxes = nodes.map((n) =>
    `<g><title>${escapeHtml(n.node.label)}</title><rect x="${n.x}" y="${n.y - 20}" width="${n.w}" height="40" rx="10" fill="${n.depth === 0 ? n.color : "#ffffff"}" stroke="${n.color}" stroke-width="1.5"/><text x="${n.x + n.w / 2}" y="${n.y + 5}" text-anchor="middle" font-size="15" fill="${n.depth === 0 ? "#ffffff" : "#1f2937"}">${escapeHtml(shorten(n.node.label))}</text></g>`,
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Microsoft YaHei, sans-serif"><rect width="100%" height="100%" fill="#f8fafc"/>${edges}${boxes}</svg>`;
}

export type ChartSeries = { name: string; values: number[] };

export function chartSvg(title: string, type: string, labels: string[], series: ChartSeries[], unit = ""): string {
  const width = Math.max(720, Math.min(1600, labels.length * 64 + 160));
  const height = 480;
  const fmt = (n: number) => String(Math.round(n * 100) / 100);
  let body = `<text x="${width / 2}" y="36" text-anchor="middle" font-size="22" font-weight="600" fill="#111827">${escapeHtml(title)}</text>`;

  if (type === "pie") {
    const values = series[0].values.map((v) => Math.max(0, v));
    const total = values.reduce((a, b) => a + b, 0);
    if (total <= 0) throw new Error("饼图数据总和必须大于零");
    let angle = -Math.PI / 2;
    const cx = 250, cy = 250, r = 160;
    values.forEach((v, i) => {
      if (!v) return;
      const next = angle + (v / total) * Math.PI * 2;
      const color = palette[i % palette.length];
      if (v === total) body += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`;
      else {
        const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
        const x2 = cx + r * Math.cos(next), y2 = cy + r * Math.sin(next);
        body += `<path d="M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${next - angle > Math.PI ? 1 : 0} 1 ${x2},${y2} Z" fill="${color}" stroke="#fff" stroke-width="2"/>`;
      }
      angle = next;
    });
    labels.forEach((l, i) => {
      const y = 85 + i * Math.min(28, 350 / Math.max(1, labels.length));
      body += `<rect x="460" y="${y - 12}" width="14" height="14" rx="3" fill="${palette[i % palette.length]}"/><text x="484" y="${y}" font-size="14" fill="#374151">${escapeHtml(shorten(l, 20))}：${fmt(values[i])}${escapeHtml(unit)} (${fmt(values[i] / total * 100)}%)</text>`;
    });
  } else {
    const allValues = series.flatMap((s) => s.values);
    let min = Math.min(0, ...allValues);
    let max = Math.max(0, ...allValues);
    if (min === max) max = min + 1;
    const left = 75, right = width - 35, top = 75, bottom = 365;
    const y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top);
    for (let i = 0; i <= 5; i++) {
      const v = min + ((max - min) * i) / 5;
      body += `<line x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}" stroke="#e5e7eb"/><text x="${left - 10}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="#64748b">${fmt(v)}</text>`;
    }
    if (unit) body += `<text x="${left}" y="${top - 15}" font-size="12" fill="#64748b">${escapeHtml(unit)}</text>`;
    const step = (right - left) / Math.max(1, labels.length);
    labels.forEach((l, i) => {
      const x = left + step * (i + 0.5);
      body += `<text transform="translate(${x},${bottom + 20}) rotate(${labels.length > 8 ? -35 : 0})" text-anchor="${labels.length > 8 ? "end" : "middle"}" font-size="12" fill="#374151">${escapeHtml(shorten(l, 12))}</text>`;
    });
    series.forEach((s, si) => {
      const color = palette[si % palette.length];
      if (type === "line") {
        const pts = s.values.map((v, i) => `${left + step * (i + 0.5)},${y(v)}`).join(" ");
        body += `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="3"/>`;
        s.values.forEach((v, i) => {
          body += `<circle cx="${left + step * (i + 0.5)}" cy="${y(v)}" r="4" fill="${color}"><title>${escapeHtml(`${s.name} ${labels[i]}: ${fmt(v)}`)}</title></circle>`;
        });
      } else {
        const group = step * 0.72;
        const bw = group / series.length;
        s.values.forEach((v, i) => {
          const x = left + step * i + (step - group) / 2 + si * bw;
          body += `<rect x="${x}" y="${Math.min(y(v), y(0))}" width="${Math.max(1, bw - 2)}" height="${Math.abs(y(v) - y(0))}" rx="2" fill="${color}"><title>${escapeHtml(`${s.name} ${labels[i]}: ${fmt(v)}`)}</title></rect>`;
        });
      }
    });
    series.forEach((s, i) => {
      const x = left + i * 150;
      body += `<rect x="${x}" y="445" width="13" height="13" rx="2" fill="${palette[i % palette.length]}"/><text x="${x + 20}" y="456" font-size="13" fill="#374151">${escapeHtml(shorten(s.name, 10))}</text>`;
    });
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Microsoft YaHei, sans-serif"><rect width="100%" height="100%" fill="#ffffff"/>${body}</svg>`;
}
