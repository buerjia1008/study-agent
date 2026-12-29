// Size of the scripts and styles that a production build loads up front. Run `npm run build` first.
//   npm run bench:bundle
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { args, codeRoot, report, round } from "../lib/harness.mjs";

const dir = path.resolve(args.dist || path.join(codeRoot, ".next"));
const kb = n => round(n / 1024, 1);
const measure = files => {
  const bufs = [...new Set(files)].map(f => fs.readFileSync(path.join(dir, f)));
  return { files: bufs.length, kb: kb(bufs.reduce((n, b) => n + b.length, 0)), gzip_kb: kb(bufs.reduce((n, b) => n + zlib.gzipSync(b).length, 0)) };
};
const out = {};
for (const [name, file] of [["home", "index.html"], ["login", "login.html"]]) {
  const html = fs.readFileSync(path.join(dir, "server/app", file), "utf8").replace(/<script[^>]*noModule[^>]*>/g, "");
  const refs = ext => [...html.matchAll(new RegExp(`(?:src|href)="/_next/(static/[^"?]+\\.${ext})`, "g"))].map(m => decodeURIComponent(m[1]));
  out[name] = { js: measure(refs("js")), css: measure(refs("css")) };
}
console.log(JSON.stringify(out, null, 2));
report(args.section || "bundle", out);
