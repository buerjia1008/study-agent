// 登录智学并创建外部 MCP 访问令牌。令牌输出到标准输出，请妥善保存。
import readline from "node:readline/promises";

const base = new URL(process.env.STUDY_MCP_URL || "http://127.0.0.1:3000");
if (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))) {
  throw new Error("远程地址必须使用 HTTPS");
}

async function hidden(prompt) {
  if (!process.stdin.isTTY) throw new Error("请在交互式终端中运行");
  process.stderr.write(prompt);
  return new Promise((resolve, reject) => {
    let value = "";
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stderr.write("\n");
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          finish();
          reject(new Error("已取消"));
          return;
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
const username = process.env.STUDY_USERNAME || await rl.question("用户名：");
rl.close();
const password = process.env.STUDY_PASSWORD || await hidden("密码：");

const login = await fetch(new URL("/api/auth/login", base), {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username, password }),
});
if (!login.ok) {
  const data = await login.json().catch(() => ({}));
  console.error(data.error || `登录失败（HTTP ${login.status}）`);
  process.exit(1);
}
const cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const res = await fetch(new URL("/api/mcp/tokens", base), {
  method: "POST",
  headers: { "Content-Type": "application/json", Cookie: cookie },
  body: JSON.stringify({ name: "外部 MCP 客户端", days: 7 }),
});
const data = await res.json().catch(() => ({}));
if (!res.ok) {
  console.error(data.error || `创建令牌失败（HTTP ${res.status}）`);
  process.exit(1);
}
console.error(`已创建令牌，有效期至 ${data.expires_at}。请妥善保存，此令牌只显示一次。`);
console.log(data.token);
