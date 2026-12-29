const functions: Record<string, { arity: [number, number]; apply: (...args: number[]) => number }> = {
  sin: { arity: [1, 1], apply: Math.sin }, cos: { arity: [1, 1], apply: Math.cos }, tan: { arity: [1, 1], apply: Math.tan },
  asin: { arity: [1, 1], apply: Math.asin }, acos: { arity: [1, 1], apply: Math.acos }, atan: { arity: [1, 1], apply: Math.atan },
  sinh: { arity: [1, 1], apply: Math.sinh }, cosh: { arity: [1, 1], apply: Math.cosh }, tanh: { arity: [1, 1], apply: Math.tanh },
  sqrt: { arity: [1, 1], apply: Math.sqrt }, cbrt: { arity: [1, 1], apply: Math.cbrt }, abs: { arity: [1, 1], apply: Math.abs },
  ln: { arity: [1, 1], apply: Math.log },
  log: { arity: [1, 2], apply: (x, base) => base == null ? Math.log10(x) : Math.log(x) / Math.log(base) },
  log10: { arity: [1, 1], apply: Math.log10 }, log2: { arity: [1, 1], apply: Math.log2 },
  exp: { arity: [1, 1], apply: Math.exp }, floor: { arity: [1, 1], apply: Math.floor }, ceil: { arity: [1, 1], apply: Math.ceil },
  round: { arity: [1, 2], apply: (x, digits = 0) => Math.round(x * 10 ** digits) / 10 ** digits },
  min: { arity: [1, 32], apply: Math.min }, max: { arity: [1, 32], apply: Math.max }, pow: { arity: [2, 2], apply: Math.pow },
  sum: { arity: [1, 32], apply: (...xs) => xs.reduce((a, b) => a + b, 0) },
  avg: { arity: [1, 32], apply: (...xs) => xs.reduce((a, b) => a + b, 0) / xs.length },
};

export function calculate(expression: string): number {
  if (!expression || expression.length > 1000) throw new Error("表达式为空或过长");
  const src = expression.replace(/×/g, "*").replace(/÷/g, "/").replace(/（/g, "(").replace(/）/g, ")").replace(/π/g, "pi").replace(/−/g, "-");
  const tokens: string[] = [];
  const re = /\s*(?:(\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_][A-Za-z_0-9]*)|(\*\*|[+\-*/%^(),!]))/gy;
  let pos = 0;
  while (pos < src.length) {
    if (/^\s+$/.test(src.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new Error(`表达式包含无法识别的字符：${src.slice(pos, pos + 8)}`);
    tokens.push(m[1] || m[2] || m[3]);
    pos = re.lastIndex;
  }
  const startsValue = (t: string | undefined) => Boolean(t && (/^(?:\d|\.)/.test(t) || /^[A-Za-z_]/.test(t) || t === "("));
  let i = 0;
  let depth = 0;
  const peek = () => tokens[i];
  const eat = (t: string) => {
    if (tokens[i] !== t) throw new Error(`表达式格式错误，缺少 ${t}`);
    i++;
  };

  function add(): number {
    let v = mul();
    while (peek() === "+" || peek() === "-") {
      const op = tokens[i++];
      const r = mul();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  function mul(): number {
    let v = unary();
    while (peek() === "*" || peek() === "/" || peek() === "%" || startsValue(peek())) {
      const implicit = startsValue(peek());
      const op = implicit ? "*" : tokens[i++];
      // A trailing percent is a postfix conversion; percent before another value stays modulo.
      if (op === "%" && !startsValue(peek())) {
        v = v / 100;
        continue;
      }
      const r = unary();
      if ((op === "/" || op === "%") && r === 0) throw new Error("除数不能为零");
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }
  function unary(): number {
    if (++depth > 100) throw new Error("表达式过于复杂");
    try {
      if (peek() === "+") { i++; return unary(); }
      if (peek() === "-") { i++; return -unary(); }
      return power();
    } finally {
      depth--;
    }
  }
  function power(): number {
    const v = postfix();
    if (peek() === "^" || peek() === "**") {
      i++;
      return v ** unary();
    }
    return v;
  }
  function postfix(): number {
    let v = primary();
    while (peek() === "!") {
      i++;
      if (!Number.isInteger(v) || v < 0 || v > 170) throw new Error("阶乘仅支持 0 到 170 的整数");
      let f = 1;
      for (let k = 2; k <= v; k++) f *= k;
      v = f;
    }
    return v;
  }
  function primary(): number {
    const t = tokens[i++];
    if (t === undefined) throw new Error("表达式不完整");
    if (/^(?:\d|\.)/.test(t)) return Number(t);
    if (t === "(") {
      const v = add();
      eat(")");
      return v;
    }
    const name = t.toLowerCase();
    if (name === "pi") return Math.PI;
    if (name === "e") return Math.E;
    if (Object.prototype.hasOwnProperty.call(functions, name)) {
      eat("(");
      const args: number[] = [];
      if (peek() !== ")") {
        do {
          args.push(add());
          if (peek() !== ",") break;
          i++;
        } while (true);
      }
      eat(")");
      const fn = functions[name];
      if (args.length < fn.arity[0] || args.length > fn.arity[1])
        throw new Error(fn.arity[0] === fn.arity[1] ? `函数 ${name} 需要 ${fn.arity[0]} 个参数` : `函数 ${name} 需要 ${fn.arity[0]} 到 ${fn.arity[1]} 个参数`);
      if (name === "log" && args.length === 2 && (args[1] <= 0 || args[1] === 1)) throw new Error("对数的底数必须大于 0 且不等于 1");
      return fn.apply(...args);
    }
    throw new Error(`无法识别：${t}`);
  }
  const result = add();
  if (i !== tokens.length) throw new Error(`表达式存在多余内容：${tokens[i]}`);
  if (!Number.isFinite(result)) throw new Error("计算结果不是有限实数");
  return result;
}

export function statistics(values: number[], other?: number[]) {
  if (!values.length) throw new Error("请提供至少一个数值");
  const sorted = [...values].sort((a, b) => a - b);
  const n = values.length;
  const sum = values.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const quantile = (q: number) => {
    const p = (n - 1) * q;
    const lo = Math.floor(p), hi = Math.ceil(p);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (p - lo);
  };
  const squares = values.reduce((a, b) => a + (b - mean) ** 2, 0);
  const freq = new Map<number, number>();
  for (const v of values) freq.set(v, (freq.get(v) || 0) + 1);
  const maxFreq = Math.max(...freq.values());
  const round = (v: number) => Math.round(v * 1e8) / 1e8;
  const result: Record<string, any> = {
    count: n, sum: round(sum), mean: round(mean), median: round(quantile(0.5)),
    min: sorted[0], max: sorted[n - 1], range: round(sorted[n - 1] - sorted[0]),
    q1: round(quantile(0.25)), q3: round(quantile(0.75)),
    iqr: round(quantile(0.75) - quantile(0.25)),
    population_variance: round(squares / n),
    population_stddev: round(Math.sqrt(squares / n)),
    sample_variance: n > 1 ? round(squares / (n - 1)) : null,
    sample_stddev: n > 1 ? round(Math.sqrt(squares / (n - 1))) : null,
    modes: maxFreq > 1 ? [...freq].filter(([, c]) => c === maxFreq).map(([v]) => v).slice(0, 20) : [],
  };
  const q1 = quantile(0.25), q3 = quantile(0.75), iqr = q3 - q1;
  result.outliers = values.filter((v) => v < q1 - 1.5 * iqr || v > q3 + 1.5 * iqr).slice(0, 50);
  if (other) {
    if (other.length !== n) throw new Error("两组数据的长度必须相同");
    if (n > 1) {
      const om = other.reduce((a, b) => a + b, 0) / n;
      let cov = 0, ov = 0;
      for (let k = 0; k < n; k++) {
        cov += (values[k] - mean) * (other[k] - om);
        ov += (other[k] - om) ** 2;
      }
      result.correlation = squares && ov ? round(cov / Math.sqrt(squares * ov)) : null;
      result.linear_regression = squares
        ? { slope: round(cov / squares), intercept: round(om - (cov / squares) * mean) }
        : null;
    }
  }
  return result;
}

const units: Record<string, { group: string; factor: number }> = {};
function addUnits(group: string, entries: Record<string, number>) {
  for (const [k, factor] of Object.entries(entries)) units[k] = { group, factor };
}
addUnits("length", { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mile: 1609.344 });
addUnits("mass", { mg: 1e-6, g: 0.001, kg: 1, t: 1000, lb: 0.45359237, oz: 0.028349523125 });
addUnits("time", { ms: 0.001, s: 1, min: 60, h: 3600, day: 86400, week: 604800 });
addUnits("area", { m2: 1, km2: 1e6, cm2: 1e-4, ha: 10000, mu: 666.6666667, acre: 404.68564224 });
addUnits("volume", { ml: 0.001, l: 1, m3: 1000, gallon: 3.785411784 });
addUnits("data", { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 });
addUnits("speed", { "m/s": 1, "km/h": 1 / 3.6, mph: 0.44704 });

export function convertUnit(value: number, from: string, to: string) {
  const temps = ["C", "F", "K"];
  if (temps.includes(from) && temps.includes(to)) {
    const c = from === "C" ? value : from === "F" ? (value - 32) * 5 / 9 : value - 273.15;
    return to === "C" ? c : to === "F" ? c * 9 / 5 + 32 : c + 273.15;
  }
  const a = units[from], b = units[to];
  if (!a || !b || a.group !== b.group) {
    throw new Error(`不支持的单位换算。支持：${[...Object.keys(units), ...temps].join(", ")}`);
  }
  return value * a.factor / b.factor;
}
