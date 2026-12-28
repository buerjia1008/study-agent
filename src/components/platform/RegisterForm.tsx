"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, GraduationCap, UserRound } from "lucide-react";
import { request } from "../shared/api";
import { arr, Button, cx, errMsg, Field, SearchInput } from "../shared/ui";
import { classOptionLabel } from "./management-ui";

const initial = {
  role: "student", real_name: "", student_no: "", username: "", password: "", confirm_password: "",
  department: "", major: "", grade: String(new Date().getFullYear()), student_category: "本科生",
  class_name: "", title: "", phone: "", email: "", invite_code: "", reason: "",
};

export default function RegisterForm() {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState(initial);
  const [courses, setCourses] = useState<any[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [show, setShow] = useState(false);
  const teacher = form.role === "teacher";
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    let alive = true;
    request("/api/auth/register")
      .then((d) => {
        if (!alive) return;
        setCourses(arr(d.courses));
        setDepartments(arr(d.departments));
        if (d.open === false) setError("系统暂不开放注册，如需账号请联系管理员。");
      })
      .catch((e) => { if (alive) setError(errMsg(e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const visible = useMemo(() => courses.filter((c) =>
    (teacher || c.enrollment_open) &&
    `${c.name} ${c.code} ${c.department} ${c.teacher_name}`.toLowerCase().includes(query.trim().toLowerCase()),
  ), [courses, query, teacher]);

  function validateStep(s: number): string {
    if (s === 0) {
      if (form.real_name.trim().length < 2) return "请填写真实姓名，至少 2 个字符";
      if (!/^[\p{L}\p{N}_-]{2,64}$/u.test(form.student_no.trim())) return `请填写有效的${teacher ? "工号" : "学号"}`;
      const username = form.username.trim() || form.student_no.trim();
      if (!/^[\p{L}\p{N}_.@-]{2,64}$/u.test(username)) return "用户名需为 2 至 64 个字符";
      if (form.password.length < 6) return "密码至少需要 6 位";
      if (form.password !== form.confirm_password) return "两次输入的密码不一致";
    }
    if (s === 1) {
      if (!form.department.trim()) return "请填写院系";
      if (teacher) {
        if (!form.title.trim()) return "请填写教师职称";
        if (!form.phone.trim() && !form.email.trim()) return "请填写手机号或邮箱";
      } else {
        if (!form.major.trim()) return "请填写专业";
        if (!/^\d{4}$/.test(form.grade.trim())) return "年级请填写 4 位入学年份";
        if (!form.class_name.trim()) return "请填写行政班级";
        if (!form.phone.trim()) return "请填写手机号";
        if (!form.email.trim()) return "请填写邮箱";
      }
      if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return "邮箱格式不正确";
      if (form.phone.trim() && !/^(\+?86[- ]?)?1[3-9]\d{9}$|^\+?\d[\d -]{5,18}\d$/.test(form.phone.trim())) return "联系电话格式不正确";
    }
    return "";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (step < 2) {
      const message = validateStep(step);
      if (message) return setError(message);
      setStep(step + 1);
      return;
    }
    for (let s = 0; s < 2; s++) {
      const message = validateStep(s);
      if (message) { setStep(s); return setError(message); }
    }
    const chosen = Object.entries(selected).map(([course_id, class_id]) => ({ course_id, class_id: class_id || null }));
    if (!chosen.length && !( !teacher && form.invite_code.trim()))
      return setError(teacher ? "请至少选择一门授课课程" : "请至少选择一门课程，或填写班级邀请码");
    setBusy(true);
    try {
      await request("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          username: form.username.trim() || form.student_no.trim(),
          invite_code: teacher ? "" : form.invite_code.trim(),
          courses: chosen,
        }),
      });
      window.location.href = "/?view=enrollment&tab=mine";
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }

  const input = (key: keyof typeof initial, label: string, required = true, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Field label={label} required={required}>
      <input className="input" required={required} value={form[key]} onChange={(e) => set(key, e.target.value)} {...props} />
    </Field>
  );

  return (
    <form className="form-stack" method="post" onSubmit={submit}>
      <div className="mgmt-steps">
        {["账号信息", teacher ? "教学与联系信息" : "学籍与联系信息", teacher ? "选择授课课程" : "选择学习课程"].map((label, i) => (
          <button type="button" key={label} className={cx(step === i && "active")} disabled={i > step} onClick={() => { setStep(i); setError(""); }}>
            {i + 1}. {label}
          </button>
        ))}
      </div>

      {step === 0 && <>
        <div className="mgmt-role" role="radiogroup" aria-label="注册身份">
          {[
            { value: "student", label: "我是学生", icon: UserRound },
            { value: "teacher", label: "我是教师", icon: GraduationCap },
          ].map((r) => (
            <button type="button" role="radio" aria-checked={form.role === r.value} key={r.value} className={cx(form.role === r.value && "active")}
              onClick={() => { if (form.role !== r.value) { set("role", r.value); setSelected({}); setError(""); } }}>
              <r.icon size={17} />{r.label}
            </button>
          ))}
        </div>
        <div className="form-grid">
          {input("real_name", "真实姓名", true, { autoComplete: "name", maxLength: 80 })}
          {input("student_no", teacher ? "工号" : "学号", true, { maxLength: 64 })}
        </div>
        <Field label="登录用户名" hint="留空时使用学号或工号作为登录用户名。">
          <input className="input" autoComplete="username" maxLength={64} value={form.username} onChange={(e) => set("username", e.target.value)} placeholder={form.student_no || "请输入登录用户名"} />
        </Field>
        <div className="form-grid">
          {input("password", "密码", true, { type: show ? "text" : "password", autoComplete: "new-password", minLength: 6, maxLength: 128, placeholder: "至少 6 位" })}
          {input("confirm_password", "确认密码", true, { type: show ? "text" : "password", autoComplete: "new-password", maxLength: 128 })}
        </div>
        <label className="row gap-sm small"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />显示密码</label>
      </>}

      {step === 1 && <>
        <div className="form-grid">
          {input("department", "院系", true, { list: "register-departments", maxLength: 200, placeholder: "选择或输入院系" })}
          {teacher
            ? input("title", "职称", true, { list: "register-titles", maxLength: 64, placeholder: "例如：讲师" })
            : input("major", "专业", true, { maxLength: 120 })}
          {!teacher && <>
            <Field label="学生类别" required>
              <select className="select" value={form.student_category} onChange={(e) => set("student_category", e.target.value)}>
                {["本科生", "硕士研究生", "博士研究生"].map((c) => <option key={c}>{c}</option>)}
              </select>
            </Field>
            {input("grade", "入学年份", true, { inputMode: "numeric", pattern: "[0-9]{4}", maxLength: 4 })}
            {input("class_name", "行政班级", true, { maxLength: 120, placeholder: "例如：数据科学 2026 级 1 班" })}
          </>}
          {input("phone", "手机号", !teacher, { type: "tel", autoComplete: "tel", maxLength: 32 })}
          {input("email", "邮箱", !teacher, { type: "email", autoComplete: "email", maxLength: 200 })}
        </div>
        {teacher && <p className="muted small">手机号和邮箱至少填写一项。</p>}
        <datalist id="register-departments">{departments.map((d) => <option key={d} value={d} />)}</datalist>
        <datalist id="register-titles">{["助教", "讲师", "副教授", "教授", "实验员", "高级实验师"].map((d) => <option key={d} value={d} />)}</datalist>
      </>}

      {step === 2 && <>
        <div className="inline-note">{teacher ? "授课申请由管理员审核，审核通过后可开始教学。" : "选课申请由任课教师或管理员审核，审核通过后可进入课程。"}</div>
        <SearchInput value={query} onChange={setQuery} placeholder="搜索课程名称、代码或教师" />
        <div className="mgmt-register-courses">
          {loading ? <div className="mgmt-register-course muted">正在加载课程…</div> :
            visible.length ? visible.map((c) => {
              const checked = Object.prototype.hasOwnProperty.call(selected, c.id);
              return (
                <div className="mgmt-register-course" key={c.id}>
                  <label>
                    <input type="checkbox" className="mgmt-check" checked={checked} onChange={(e) => setSelected((s) => {
                      const next = { ...s };
                      if (e.target.checked) next[c.id] = ""; else delete next[c.id];
                      return next;
                    })} />
                    <span><strong>{c.name}</strong><small>{[c.code, c.department, c.teacher_name, c.term].filter(Boolean).join(" · ")}</small></span>
                  </label>
                  {checked && !teacher && arr(c.classes).length > 0 && (
                    <select className="select" aria-label={`${c.name}的教学班`} value={selected[c.id]} onChange={(e) => setSelected((s) => ({ ...s, [c.id]: e.target.value }))}>
                      <option value="">由教师分配班级</option>
                      {arr(c.classes).map((cl) => <option key={cl.id} value={cl.id} disabled={cl.full}>{classOptionLabel(cl)}</option>)}
                    </select>
                  )}
                </div>
              );
            }) : <div className="mgmt-register-course muted">没有找到可选课程</div>}
        </div>
        <div className="muted small">已选择 {Object.keys(selected).length} 门课程</div>
        {!teacher && input("invite_code", "班级邀请码", false, { maxLength: 40, placeholder: "选填，填写后同时提交入班申请" })}
        <Field label="申请说明"><textarea className="textarea" rows={2} maxLength={500} value={form.reason} onChange={(e) => set("reason", e.target.value)} placeholder="选填" /></Field>
      </>}

      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="row gap-sm">
        {step > 0 && <button type="button" className="btn btn-lg" disabled={busy} onClick={() => { setStep(step - 1); setError(""); }}><ArrowLeft size={16} />上一步</button>}
        <Button type="submit" className="btn-primary btn-lg grow" loading={busy}>{step < 2 ? "下一步" : "提交注册申请"}{!busy && <ArrowRight size={16} />}</Button>
      </div>
    </form>
  );
}
