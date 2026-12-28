import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = process.env.STUDY_AGENT_BASE || "http://127.0.0.1:3000";
const tasks = JSON.parse(fs.readFileSync(path.join(root, "eval/tasks.json"), "utf8"));

async function login(role) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: role, password: `${role}123` }),
  });
  const cookie = res.headers.get("set-cookie");
  if (!res.ok || !cookie) throw new Error(`login failed for ${role}`);
  return cookie.split(";")[0];
}

const cookies = { student: await login("student"), teacher: await login("teacher") };

async function request(role, url, body, method = "POST") {
  return fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookies[role] },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const rows = [];
for (const task of tasks) {
  const started = Date.now();
  const events = new Map();
  let conversationId;
  let error = "";
  try {
    const res = await request(task.role, "/api/agent/chat", { message: task.question });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    const decoder = new TextDecoder();
    let buffer = "";
    const handle = async (line) => {
      if (!line.trim()) return;
      const e = JSON.parse(line);
      const prev = events.get(e.id) || {};
      events.set(e.id, {
        ...prev, ...e,
        content: typeof e.delta === "string" ? (prev.content || "") + e.delta : e.content ?? prev.content,
        data: { ...(prev.data || {}), ...(e.data || {}) },
      });
      if (e.type === "start" && e.data?.conversation_id) conversationId = e.data.conversation_id;
      if (e.type === "error") error = e.content || "agent error";
      if (e.type === "form" && e.status === "waiting") {
        const values = {};
        for (const f of e.data.fields || []) {
          if (task.form && f.name in task.form) values[f.name] = task.form[f.name];
          else if (f.default !== undefined) values[f.name] = f.default;
          else if (f.options?.length) values[f.name] = f.type === "multiselect" ? [f.options[0].value] : f.options[0].value;
          else if (f.type === "number") values[f.name] = 3;
          else values[f.name] = "";
        }
        // The first course option is replaced by the user's first accessible course when needed.
        if (task.form) {
          for (const f of e.data.fields || []) {
            if (/course/.test(f.name) && f.options?.length) values[f.name] = f.options[0].value;
          }
        }
        await request(task.role, "/api/agent/respond", { id: e.data.form_id, values });
      }
      if (e.type === "approval" && e.status === "waiting") {
        await request(task.role, "/api/agent/respond", { id: e.data.approval_id, approved: false });
      }
    };
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        await handle(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
      }
    }
    buffer += decoder.decode();
    await handle(buffer);
  } catch (e) {
    error = e.message;
  }

  const list = [...events.values()];
  const tools = list.filter((e) => e.type === "tool").map((e) => e.data?.name);
  const texts = list.filter((e) => e.type === "text" && !e.parent_id);
  const answer = (texts.filter((e) => !e.data?.intermediate).at(-1) || texts.at(-1))?.content || "";
  const checks = {
    completed: !error && list.some((e) => e.type === "done") && Boolean(answer.trim()),
    tools: !task.expect_any_tool || task.expect_any_tool.some((t) => tools.includes(t)),
    content: !task.expect_contains || task.expect_contains.some((s) => answer.includes(s)),
    form: !task.expect_form || list.some((e) => e.type === "form"),
    artifact: !task.expect_artifact || list.some((e) =>
      (e.type === "artifact" && task.expect_artifact.includes(e.data?.kind)) ||
      (e.type === "cards" && (e.data?.cards || []).some((c) => task.expect_artifact.includes(c.kind)))),
    approval: !task.expect_approval || list.some((e) => e.type === "approval"),
    citation: !task.expect_citation || list.some((e) => e.type === "citation"),
    clean: !/不入库公开仓库|本地课程资料副本/.test(answer),
  };
  const ok = Object.values(checks).every(Boolean);
  rows.push({ id: task.id, ok, checks, tools, duration_ms: Date.now() - started, answer: answer.slice(0, 300), error });
  console.log(`${ok ? "PASS" : "FAIL"} ${task.id} (${Math.round((Date.now() - started) / 1000)}s) ${tools.join(", ")}`);
  if (!ok) {
    const failed = Object.entries(checks).filter(([, value]) => !value).map(([name]) => name);
    console.log(`  failed checks: ${failed.join(", ")}${error ? `; ${error}` : ""}`);
  }

  // Remove generated practice assessments and evaluation conversations.
  for (const e of list) {
    if (e.type === "artifact" && e.data?.kind === "assessment" && e.data?.id) {
      await request(task.role, "/api/rpc", { action: "assessments.delete", id: e.data.id }).catch(() => {});
    }
  }
  if (conversationId) await request(task.role, `/api/agent/conversations?id=${encodeURIComponent(conversationId)}`, null, "DELETE").catch(() => {});
}

const pass = rows.filter((r) => r.ok).length;
const report = { total: rows.length, pass, accuracy: rows.length ? pass / rows.length : 0, rows };
fs.mkdirSync(path.join(root, "eval"), { recursive: true });
fs.writeFileSync(path.join(root, "eval/last-report.json"), JSON.stringify(report, null, 2));
console.log(`${pass}/${rows.length} passed`);
if (pass !== rows.length) process.exitCode = 1;
