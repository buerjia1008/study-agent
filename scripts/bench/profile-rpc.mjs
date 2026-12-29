// In-process timing for each RPC in the load-test mix. Useful for finding hot paths.
import { createHash } from "node:crypto";
import { args, isolate, load, mean, report, round, writeJson } from "../lib/harness.mjs";
import { populate, workload } from "../lib/population.mjs";

process.env.EMBEDDING_API_BASE = "";
isolate();
load("lib/platform/init.ts").ensureInit();
const db = load("lib/core/db.ts"), access = load("lib/core/access.ts"), { dispatch } = load("lib/platform/rpc.ts");
const pop = populate(db, access, Number(args.students || 600));
const wl = workload(pop);
let tracing = false, n = 0; const sqls = new Map();
if (args.trace) {
  const proto = Object.getPrototypeOf(db.getDb().prepare("SELECT 1"));
  for (const m of ["all", "get", "run"]) {
    const f = proto[m];
    proto[m] = function (...a) {
      if (!tracing) return f.apply(this, a);
      const t = performance.now(), r = f.apply(this, a), sql = this.sourceSQL;
      if (sql.startsWith("SELECT total_changes")) return r; // cache bookkeeping, excluded from statement counts
      const e = sqls.get(sql) || { n: 0, ms: 0 };
      e.n++; e.ms += performance.now() - t; sqls.set(sql, e); n++;
      return r;
    };
  }
}
const out = {}, digest = {};
const reps = Number(args.reps || 8);
let weighted = 0, W = 0;
for (const x of wl.list) {
  if (args.only && !`${x.role}:${x.action}`.includes(args.only)) continue;
  const times = [];
  const key = `${x.role}:${x.action}`;
  try {
    for (let i = -1; i < reps; i++) {
      const uid = x.role === "teacher" ? pop.teacher : pop.users[(i + 1) % 20].id;
      const t = performance.now();
      const r = await dispatch(access.userById(uid), x.action, wl.params(x, 0, uid));
      if (i >= 0) times.push(performance.now() - t);
      if (i === 0) digest[key] = createHash("sha1").update(JSON.stringify(r).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "")).digest("hex");
    }
    n = 0; tracing = Boolean(args.trace);
    const uid = x.role === "teacher" ? pop.teacher : pop.users[1].id;
    await dispatch(access.userById(uid), x.action, wl.params(x, 0, uid));
    tracing = false;
    out[key] = { ms: round(mean(times), 2), ...(args.trace ? { queries: n } : {}) };
    weighted += mean(times) * x.w; W += x.w;
  } catch (e) { tracing = false; out[key] = { error: e.message }; }
}
console.table(out);
console.log("加权平均", round(weighted / W, 2), "ms");
if (args.trace) for (const [s, e] of [...sqls].sort((a, b) => b[1].ms - a[1].ms).slice(0, 15)) console.log(round(e.ms, 1), e.n, s.replace(/\s+/g, " ").slice(0, 200));
if (args.digest) writeJson(args.digest, digest);
if (args.dump) {
  const u = args.dump.startsWith("teacher") ? pop.teacher : pop.users[1].id;
  writeJson(args.to, await dispatch(access.userById(u), args.dump.split(":")[1], {}));
}
if (args.report) report(args.section || "rpc_profile", { scale: pop.scale, weighted_mean_ms: round(weighted / W, 2), actions: out });
db.getDb().close();
process.exit(0);
