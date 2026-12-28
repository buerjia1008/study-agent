const aliases: Record<string, string> = {
  "@st.cache_data": "数据缓存",
  "st.cache_data": "数据缓存",
  "@st.cache_resource": "共享资源缓存",
  "st.cache_resource": "共享资源缓存",
  "使用@st.cache_resource管理连接池": "数据库连接池管理",
  "st.write": "文本与富文本展示",
  "st.write万能输出": "文本与富文本展示",
  "使用st.empty进行增量更新": "页面增量更新",
  "st.set_page_config": "页面配置与主题设置",
  "使用st.session_state实现主题切换": "用户个性化设置",
  "st.session_state": "会话状态管理",
  "st.secrets": "敏感信息与密钥管理",
  "第一步：secrets.toml配置": "敏感信息与密钥管理",
  "st-folium": "交互式地图扩展",
  "st-aggrid": "高级数据表格扩展",
  "streamlit-lottie": "网页动画展示",
  "Streamlit Community Cloud": "Streamlit 云端部署",
  "使用requirements.txt管理依赖": "项目结构与依赖管理",
  "使用GIT进行版本控制": "Git 版本控制",
  "JSON数据优雅呈现": "表格与结构化数据展示",
  "旋转器": "状态提示与异常处理",
  "哈希密码": "密码哈希与存储",
};

const generic = /^(本章小结|本章总结|本章概述|本章简介|总结|小结|概述|简介|思考题|练习题?|课后习题|习题|作业|综合案例|其他|其它|未分类|无|目录|前言|附录|参考文献|实战指令示例|关键实现思路|核心实现思路.*|完整代码实现.*|第[一二三四五六七八九十\d]+步.*)$/;

export function normalizeKnowledge(value: string): string {
  let s = String(value ?? "").normalize("NFKC").trim();
  if (!s) return "";
  s = s.replace(/`/g, "").replace(/^#+\s*/, "").replace(/\s+/g, " ").trim();
  if (aliases[s]) return aliases[s];
  s = s
    .replace(/^(?:知识点\s*\d*\s*[:：]\s*)/, "")
    .replace(/^\d+(?:\.\d+)*[.、．\s]+(?=[\u4e00-\u9fff])/, "")
    .replace(/^(?:综合案例|拓展应用|练习|上机实践任务)\s*[:：]\s*/, "")
    .replace(/[。；;，,：:]+$/, "")
    .trim();
  return aliases[s] || s;
}

export function isValidKnowledge(value: string): boolean {
  const s = String(value ?? "").trim();
  if (!s || s.length > 60) return false;
  if (generic.test(s)) return false;
  if (/[@`{}<>;=]|https?:\/\//i.test(s)) return false;
  if (/\b[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*/i.test(s)) return false;
  if (/[a-z0-9]_[a-z0-9]/i.test(s)) return false;
  if (/\(\s*\)|（\s*）/.test(s)) return false;
  if (/^(?:import|from|def|class|return|print)\s/.test(s)) return false;
  if (/^[\d\s._-]+$/.test(s)) return false;
  if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(s)) return false;
  return true;
}

function chinese(n: number): string {
  const d = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  if (n <= 0 || n >= 100) return String(n);
  if (n < 10) return d[n];
  const tens = Math.floor(n / 10);
  return `${tens === 1 ? "" : d[tens]}十${n % 10 ? d[n % 10] : ""}`;
}

export function standardChapter(value: string): string {
  let s = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!s) return "";
  s = s.replace(/^第\s*(\d+|[一二两三四五六七八九十零]+)\s*章\s*[:：、.-]?\s*/, (_, n: string) => {
    const num = /^\d+$/.test(n) ? chinese(Number(n)) : n;
    return `第${num}章 `;
  }).trim();
  s = s.replace(/STREAMLIT/g, "Streamlit");
  s = s.replace(/^(第.+?章) Streamlit 极速入门$/, "$1 Streamlit 入门");
  s = s.replace(/^(第.+?章) 用户交互与组件：赋予应用生命力$/, "$1 用户交互与组件");
  s = s.replace(/^(第.+?章) 连接外部数据源与安全$/, "$1 外部数据源与应用安全");
  return s;
}

function grams(s: string): Set<string> {
  const t = s.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  if (t.length === 1) out.add(t);
  return out;
}

export function matchKnowledge(
  candidates: { title: string; description?: string }[],
  label: string,
  content = "",
): string {
  if (!candidates.length) return "";
  const normalized = normalizeKnowledge(label);
  const exact = candidates.find((c) => c.title === normalized);
  if (exact) return exact.title;
  const l = grams(isValidKnowledge(normalized) ? normalized : "");
  const body = grams(content.slice(0, 1500));
  let best = candidates[0].title;
  let bestScore = -1;
  for (const c of candidates) {
    const title = grams(c.title);
    const desc = grams(`${c.title}${c.description || ""}`);
    let ls = 0;
    for (const x of l) if (title.has(x)) ls += 1;
    let bs = 0;
    for (const x of desc) if (body.has(x)) bs += title.has(x) ? 2 : 0.5;
    const score = (l.size ? (3 * ls) / Math.max(1, Math.min(l.size, title.size || 1)) : 0) +
      bs / Math.sqrt(Math.max(1, desc.size));
    if (score > bestScore) {
      bestScore = score;
      best = c.title;
    }
  }
  return best;
}
