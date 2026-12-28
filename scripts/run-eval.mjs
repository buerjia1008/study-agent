import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = process.env.STUDY_AGENT_BASE || "http://127.0.0.1:3000";
const tasks = JSON.parse(fs.readFileSync(path.join(root, "eval/tasks.json"), "utf8"));

async function login(role) {
  const username = role === "teacher" ? "teacher" : "student";
  const password = role === "teacher" ? "teacher123" : "student123";
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const cookie = res.headers.get("set-cookie");
  if (!res.ok || !cookie) throw new Error(`login failed for ${role}`);
  return cookie.split(";")[0];
}

const cookies = {
  student: await login("student"),
  teacher: await login("teacher"),
};

let pass = 0;
const rows = [];
for (const task of tasks) {
  const res = await fetch(`${base}/api/agent/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookies[task.role] },
    body: JSON.stringify({ question: task.question, slots: task.slots || {} }),
  });
  const data = await res.json();
  const events = data.events || [];
  const plan = events.find((e) => e.type === "plan")?.plan;
  const tools = events.filter((e) => e.type === "tool").map((e) => e.result.tool);
  const answer = events.find((e) => e.type === "answer")?.text || "";
  const follow = events.some((e) => e.type === "follow_up");
  let ok = plan?.intent === task.expect_intent;
  if (task.expect_tool) ok = ok && tools.includes(task.expect_tool);
  if (task.expect_follow_up) ok = ok && follow;
  if (task.expect_contains) ok = ok && task.expect_contains.some((s) => answer.includes(s));
  if (ok) pass += 1;
  rows.push({ id: task.id, ok, intent: plan?.intent, tools, answer: answer.slice(0, 80) });
}

const report = { total: tasks.length, pass, accuracy: pass / tasks.length, rows };
fs.mkdirSync(path.join(root, "eval"), { recursive: true });
fs.writeFileSync(path.join(root, "eval/last-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (pass !== tasks.length) process.exitCode = 1;
