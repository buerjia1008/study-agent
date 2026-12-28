"use client";

import React, { useCallback, useEffect, useId, useState } from "react";
import { Brain, ClipboardList, Plus, ShieldCheck, Trash, Check } from "lucide-react";
import { request, formatDate } from "../shared/api";
import { AgentEvent, asText, errMsg, Modal, parseMaybe, post } from "./common";
import { respondInteraction } from "./store";

type Field = {
  name: string;
  label: string;
  type: "select" | "multiselect" | "number" | "text" | "date";
  options?: ({ label: string; value: any } | string)[];
  required?: boolean;
  default?: any;
  min?: number;
  max?: number;
  placeholder?: string;
  description?: string;
};

function optionsOf(f: Field): { label: string; value: any }[] {
  return (f.options || []).map((o) =>
    o && typeof o === "object" ? o : { label: String(o), value: o });
}

export function InteractionDialog({
  event: e,
  userId,
  sessionKey,
  onDismiss,
}: {
  event: AgentEvent;
  userId: string;
  sessionKey: string;
  onDismiss: () => void;
}) {
  const formId = useId();
  const fields: Field[] = Array.isArray(e.data?.fields) ? e.data.fields : [];
  const [values, setValues] = useState<Record<string, any>>(() => {
    const initial: Record<string, any> = {};
    for (const f of fields) {
      initial[f.name] = f.default !== undefined && f.default !== null
        ? f.default
        : f.type === "multiselect" ? [] : "";
    }
    return initial;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const send = async (response: { values?: Record<string, any>; approved?: boolean; cancelled?: boolean }) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await respondInteraction(userId, sessionKey, e, response);
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  };

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const errors: Record<string, string> = {};
    const output: Record<string, any> = {};
    for (const f of fields) {
      const v = values[f.name];
      const empty = v === undefined || v === null || v === "" ||
        (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0);
      if (empty) {
        if (f.required) errors[f.name] = `请填写${f.label}`;
        else if (f.type === "multiselect") output[f.name] = [];
        continue;
      }
      if (f.type === "number") {
        const n = Number(v);
        if (!Number.isFinite(n)) errors[f.name] = "请输入有效数字";
        else if (f.min !== undefined && n < f.min) errors[f.name] = `不能小于 ${f.min}`;
        else if (f.max !== undefined && n > f.max) errors[f.name] = `不能大于 ${f.max}`;
        else output[f.name] = n;
      } else output[f.name] = typeof v === "string" ? v.trim() : v;
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length) return;
    void send({ values: output });
  };

  if (e.type === "approval") {
    const details = parseMaybe(e.data?.details);
    return (
      <Modal
        title={e.data?.title || e.title || "请确认操作"}
        icon={<ShieldCheck size={21} />}
        description="智学需要你的授权才能继续执行此操作。"
        onClose={busy ? undefined : onDismiss}
        dismissible={false}
        footer={<>
          <button type="button" className="ag-btn" disabled={busy} onClick={() => send({ approved: false })}>拒绝</button>
          <button type="button" className="ag-btn ag-btn-primary" disabled={busy} onClick={() => send({ approved: true })}>
            <Check size={15} />{busy ? "正在提交…" : "批准并继续"}
          </button>
        </>}
      >
        <div className="ag-approval">
          <p>{e.data?.description || e.content || "是否允许智能体执行此操作？"}</p>
          {details != null && details !== "" && (
            <div className="ag-approval-details">
              <h4>操作详情</h4>
              {typeof details === "object" && !Array.isArray(details) ? (
                <dl>
                  {Object.entries(details).map(([k, v]) => (
                    <div key={k}>
                      <dt>{detailLabels[k] || k}</dt>
                      <dd>{typeof v === "object" && v !== null ? <pre>{asText(v)}</pre> : asText(v)}</dd>
                    </div>
                  ))}
                </dl>
              ) : <pre>{asText(details)}</pre>}
            </div>
          )}
          {error && <div className="ag-error-box" role="alert">{error}</div>}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={e.data?.title || e.title || "请补充信息"}
      icon={<ClipboardList size={21} />}
      description={e.data?.description || "补充以下信息后，智学将继续完成任务。"}
      onClose={busy ? undefined : onDismiss}
      dismissible={false}
      footer={<>
        <button type="button" className="ag-btn" disabled={busy} onClick={() => send({ cancelled: true })}>取消任务</button>
        <button type="submit" form={formId} className="ag-btn ag-btn-primary" disabled={busy}>
          {busy ? "正在提交…" : "提交并继续"}
        </button>
      </>}
    >
      <form id={formId} className="ag-form" onSubmit={submit} noValidate>
        {fields.map((f) => {
          const id = `${formId}-${f.name}`;
          const set = (v: any) => {
            setValues((old) => ({ ...old, [f.name]: v }));
            setFieldErrors((old) => ({ ...old, [f.name]: "" }));
          };
          const options = optionsOf(f);
          return (
            <div className="ag-field" key={f.name}>
              <label htmlFor={id}>
                {f.label}{f.required ? <em> *</em> : <small> 选填</small>}
              </label>
              {f.description && <div className="ag-field-help">{f.description}</div>}
              {f.type === "select" ? (
                <select id={id} className="ag-input" value={String(options.findIndex((o) => String(o.value) === String(values[f.name])))}
                  disabled={busy}
                  onChange={(ev) => {
                    const i = Number(ev.target.value);
                    set(i >= 0 ? options[i].value : "");
                  }}>
                  <option value="-1">请选择</option>
                  {options.map((o, i) => <option key={i} value={String(i)}>{o.label}</option>)}
                </select>
              ) : f.type === "multiselect" ? (
                <div className="ag-multiselect" id={id} role="group" aria-label={f.label}>
                  {options.map((o, i) => {
                    const selected: any[] = Array.isArray(values[f.name]) ? values[f.name] : [];
                    const checked = selected.some((v) => String(v) === String(o.value));
                    return (
                      <label key={i} className={checked ? "checked" : ""}>
                        <input type="checkbox" checked={checked} disabled={busy}
                          onChange={() => set(checked
                            ? selected.filter((v) => String(v) !== String(o.value))
                            : [...selected, o.value])} />
                        <span>{o.label}</span>
                      </label>
                    );
                  })}
                  {!options.length && <span className="ag-muted">暂无可选项</span>}
                </div>
              ) : (
                <input
                  id={id}
                  className="ag-input"
                  type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"}
                  value={values[f.name] ?? ""}
                  min={f.min}
                  max={f.max}
                  step={f.type === "number" ? "any" : undefined}
                  disabled={busy}
                  placeholder={f.placeholder || `请输入${f.label}`}
                  onChange={(ev) => set(ev.target.value)}
                />
              )}
              {fieldErrors[f.name] && <div className="ag-field-error">{fieldErrors[f.name]}</div>}
            </div>
          );
        })}
        {error && <div className="ag-error-box" role="alert">{error}</div>}
      </form>
    </Modal>
  );
}

const detailLabels: Record<string, string> = {
  title: "标题",
  course: "课程",
  course_id: "课程编号",
  course_name: "课程",
  description: "说明",
  due_at: "截止时间",
  class_ids: "班级",
  classes: "班级",
  content: "内容",
  count: "数量",
  action: "操作",
  id: "编号",
  name: "名称",
  publish: "发布",
};

export function MemoryDialog({ onClose }: { onClose: () => void }) {
  const [memories, setMemories] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await request<{ memories: any[] }>("/api/agent/memory");
      setMemories(Array.isArray(d.memories) ? d.memories : []);
      setError("");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    if (!content.trim() || busy) return;
    setBusy(true);
    try {
      await post("/api/agent/memory", { content: content.trim() });
      setContent("");
      await load();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setDeleting(id);
    try {
      await request(`/api/agent/memory?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      setMemories((list) => list.filter((m) => String(m.id) !== id));
      setError("");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setDeleting(null);
    }
  };

  return (
    <Modal title="学习记忆" icon={<Brain size={21} />} onClose={onClose}
      description="保存你的学习目标、偏好和常用信息，智学会在后续对话中参考这些内容。">
      <div className="ag-memory">
        <div className="ag-memory-add">
          <textarea className="ag-input" value={content} onChange={(e) => setContent(e.target.value)}
            placeholder="例如：我喜欢通过图示和实例理解概念，正在准备下周的期末考试。"
            aria-label="新增记忆" rows={3} maxLength={2000} />
          <div>
            <span className="ag-muted">{content.length}/2000</span>
            <button type="button" className="ag-btn ag-btn-primary" disabled={busy || !content.trim()} onClick={add}>
              <Plus size={15} />{busy ? "正在保存…" : "添加记忆"}
            </button>
          </div>
        </div>
        {error && (
          <div className="ag-error-box" role="alert">
            <span>{error}</span>
            <button type="button" className="ag-action" onClick={load}>重新加载</button>
          </div>
        )}
        <div className="ag-memory-list">
          {loading ? <div className="ag-empty"><span className="ag-spinner" />正在加载记忆…</div> :
            memories.length ? memories.map((m, i) => (
              <div className="ag-memory-item" key={m.id || i}>
                <span className="ag-memory-dot" />
                <div>
                  <p>{typeof m === "string" ? m : m.content}</p>
                  {m.created_at && <time>{formatDate(m.created_at)}</time>}
                </div>
                {m.id && (
                  <button type="button" className="ag-icon ag-danger-hover" title="删除记忆" aria-label="删除记忆"
                    disabled={deleting === String(m.id)} onClick={() => remove(String(m.id))}>
                    <Trash size={15} />
                  </button>
                )}
              </div>
            )) : <div className="ag-empty"><Brain size={28} /><strong>还没有保存的记忆</strong><span>添加一条记忆，让智学更了解你。</span></div>}
        </div>
      </div>
    </Modal>
  );
}

export function ConversationDialog({
  kind,
  title,
  onClose,
  onConfirm,
}: {
  kind: "rename" | "delete";
  title: string;
  onClose: () => void;
  onConfirm: (title: string) => Promise<void>;
}) {
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    if (kind === "rename" && !value.trim()) {
      setError("请输入对话名称");
      return;
    }
    setBusy(true);
    try {
      await onConfirm(value.trim());
      onClose();
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  };

  return (
    <Modal title={kind === "rename" ? "重命名对话" : "删除对话"} onClose={busy ? undefined : onClose}
      footer={<>
        <button type="button" className="ag-btn" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" form={id} className={`ag-btn ${kind === "delete" ? "ag-btn-danger" : "ag-btn-primary"}`} disabled={busy}>
          {busy ? "正在处理…" : kind === "delete" ? "删除" : "保存"}
        </button>
      </>}>
      <form id={id} className="ag-form" onSubmit={submit}>
        {kind === "rename" ? (
          <label className="ag-field"><span>对话名称</span>
            <input className="ag-input" data-autofocus value={value} maxLength={100}
              onFocus={(e) => e.currentTarget.select()} onChange={(e) => setValue(e.target.value)} />
          </label>
        ) : (
          <p className="ag-confirm-text">确定要删除对话“{title}”吗？删除后，该对话中的消息将无法恢复。</p>
        )}
        {error && <div className="ag-error-box" role="alert">{error}</div>}
      </form>
    </Modal>
  );
}
