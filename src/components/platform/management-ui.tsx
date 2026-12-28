"use client";

import { useState } from "react";
import { Button, Field, Modal, Pagination, toast, useActions } from "../shared/ui";
import "./management.css";

export const enrollmentLabels: Record<string, [string, string]> = {
  none: ["未申请", "default"],
  pending: ["待审核", "amber"],
  approved: ["已通过", "green"],
  active: ["正常", "green"],
  rejected: ["已拒绝", "red"],
  cancelled: ["已取消", "default"],
  withdrawn: ["已退出", "default"],
  disabled: ["已停用", "red"],
};

export function EnrollmentBadge({ status }: { status?: string }) {
  const [label, tone] = enrollmentLabels[status || "none"] || [status || "未知", "default"];
  return <span className={`badge badge-${tone}`}>{label}</span>;
}

export function Pager({ data, onChange }: { data: any; onChange: (page: number) => void }) {
  if (!data) return null;
  return <Pagination page={data.page} total={data.total} pageSize={data.page_size} onChange={onChange} />;
}

export function ReasonModal({
  title, description, action, params, onClose, onDone, required = true, label = "原因", confirmText = "确认",
}: {
  title: string; description?: string; action: string; params: Record<string, any>;
  onClose: () => void; onDone?: () => void | Promise<void>; required?: boolean; label?: string; confirmText?: string;
}) {
  const [reason, setReason] = useState("");
  const { busy, run } = useActions();
  return (
    <Modal title={title} description={description} onClose={onClose} size="sm">
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        if (required && !reason.trim()) return toast(`请填写${label}`, "error");
        const r = await run(action, { ...params, reason: reason.trim() }, "操作已完成");
        if (r) {
          await onDone?.();
          onClose();
        }
      }}>
        <Field label={label} required={required}>
          <textarea className="textarea" rows={4} maxLength={500} required={required} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={`请输入${label}`} />
        </Field>
        <div className="form-footer">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <Button type="submit" className="btn-primary" loading={busy}>{confirmText}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function classOptionLabel(c: any): string {
  const count = Number(c.student_count || 0);
  const capacity = Number(c.capacity || 0);
  return `${c.name}${c.term ? ` · ${c.term}` : ""}（${capacity ? `${count}/${capacity} 人` : `${count} 人，不限人数`}）${c.full ? " 已满" : ""}`;
}

export function fullDate(value?: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}
