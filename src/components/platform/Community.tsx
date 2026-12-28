"use client";

import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2, Megaphone, MessageCircle, MessagesSquare, Pencil, Plus, Send,
  Sparkles, Trash2, RotateCcw,
} from "lucide-react";
import { formatDate } from "../shared/api";
import {
  arr, Avatar, Badge, Button, cx, Empty, Field, Markdown, Modal, PageHeader,
  relativeTime, roleLabels, SearchInput, State, Tabs, toast, useActions, useData,
} from "../shared/ui";
import { CourseSelect, useApp, useCourseFilter } from "./context";

export function Announcements() {
  const { staff, admin, user, courses, classes, params, setParams } = useApp();
  const [course, setCourse] = useCourseFilter();
  const q = useData("announcements.list", course ? { course_id: course } : {});
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<any>(null);
  const { remove } = useActions();
  const focused = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (params.id && q.data) focused.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [params.id, q.data]);

  const list = arr(q.data).filter((a) => !query || `${a.title} ${a.content}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="page page-narrow">
      <PageHeader
        title="通知公告"
        description="查看课程与班级发布的最新通知。"
        actions={staff && <button className="btn btn-primary" onClick={() => setEditing({ course_id: course || (admin ? "" : courses[0]?.id || ""), class_id: "", title: "", content: "" })}><Plus size={16} />发布公告</button>}
      />
      <div className="toolbar">
        <CourseSelect value={course} onChange={setCourse} className="select-auto" />
        <span className="grow" />
        <SearchInput value={query} onChange={setQuery} placeholder="搜索公告" />
      </div>
      <State q={q}>
        {list.length ? (
          <div className="col">
            {list.map((a) => (
              <article key={a.id} ref={params.id === a.id ? focused : undefined} className={cx("card announcement", params.id === a.id && "highlighted")}>
                <div className="row between wrap">
                  <div className="row wrap gap-sm">
                    <span className="list-icon tone-blue"><Megaphone size={17} /></span>
                    {a.course_name && <Badge tone="blue">{a.course_name}</Badge>}
                    {a.class_name && <Badge>{a.class_name}</Badge>}
                    {!a.course_name && !a.class_name && <Badge>平台公告</Badge>}
                  </div>
                  <div className="row gap-xs">
                    <span className="muted small">{formatDate(a.created_at)}</span>
                    {staff && (admin || a.author_id === user.id) && (
                      <button className="icon-btn tiny" aria-label="编辑公告" onClick={() => setEditing({ ...a, course_id: a.course_id || "", class_id: a.class_id || "" })}><Pencil size={14} /></button>
                    )}
                    {staff && (
                      <button className="icon-btn tiny" aria-label="删除公告" onClick={() => void remove("announcements.delete", { id: a.id }, "删除公告", `确定删除「${a.title}」吗？`)}><Trash2 size={14} /></button>
                    )}
                  </div>
                </div>
                <h2>{a.title}</h2>
                <Markdown>{a.content}</Markdown>
                <div className="row gap-sm announcement-author"><Avatar name={a.author_name} size={22} /><span className="muted small">{a.author_name}</span></div>
              </article>
            ))}
          </div>
        ) : <div className="card"><Empty icon={<Megaphone size={26} />} title={query ? "没有找到公告" : "暂无公告"} /></div>}
      </State>
      {editing && <AnnouncementEditor initial={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function AnnouncementEditor({ initial, onClose }: { initial: any; onClose: () => void }) {
  const { courses, classes, admin } = useApp();
  const [form, setForm] = useState(initial);
  const { busy, run } = useActions();
  const course = courses.find((c) => c.id === form.course_id);
  const availableClasses = form.course_id
    ? classes.filter((c) => arr(c.courses).some((x) => x.id === form.course_id) || arr(course?.classes).some((x) => x.id === c.id))
    : classes;

  return (
    <Modal title={form.id ? "编辑公告" : "发布公告"} onClose={onClose}>
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        if (!admin && !form.course_id && !form.class_id) return toast("请选择公告所属课程或班级", "error");
        const r = await run("announcements.save", {
          ...(form.id ? { id: form.id } : {}),
          course_id: form.course_id || null,
          class_id: form.class_id || null,
          title: form.title,
          content: form.content,
        }, form.id ? "公告已更新" : "公告已发布");
        if (r) onClose();
      }}>
        <div className="form-grid">
          <Field label="课程">
            <select className="select" value={form.course_id} onChange={(e) => setForm({ ...form, course_id: e.target.value, class_id: "" })}>
              <option value="">{admin ? "不限课程" : "请选择课程"}</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="班级">
            <select className="select" value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}>
              <option value="">{form.course_id ? "课程全部班级" : "不限班级"}</option>
              {availableClasses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="公告标题" required><input className="input" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
        <Field label="公告内容" required><textarea className="textarea" required rows={7} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} /></Field>
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy}>{form.id ? "保存修改" : "发布公告"}</Button></div>
      </form>
    </Modal>
  );
}

export function Discussions() {
  const { courses, courseId, staff, user, params, setParams, ask } = useApp();
  const [course, setCourse] = useCourseFilter();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState("all");
  const [creating, setCreating] = useState(false);
  const [reply, setReply] = useState("");
  const q = useData("discussions.list", course ? { course_id: course } : {});
  const { busy, run, remove } = useActions();

  const list = arr(q.data).filter((d) => {
    if (tab === "open" && d.resolved) return false;
    if (tab === "resolved" && !d.resolved) return false;
    if (tab === "mine" && d.user_id !== user.id) return false;
    if (query && !`${d.title} ${d.content} ${d.author_name}`.toLowerCase().includes(query.toLowerCase())) return false;
    return true;
  });
  const selected = arr(q.data).find((d) => d.id === params.id);

  useEffect(() => { setReply(""); }, [params.id]);

  return (
    <div className="page">
      <PageHeader
        title="课程讨论"
        description="向教师和同学提问，交流课程中的疑问与想法。"
        actions={<>
          <button className="btn" onClick={() => ask({ prompt: "我想请教一个课程问题。" })}><Sparkles size={16} />询问智能助手</button>
          <button className="btn btn-primary" disabled={!courses.length} onClick={() => setCreating(true)}><Plus size={16} />发起讨论</button>
        </>}
      />
      <div className="toolbar">
        <Tabs value={tab} onChange={setTab} items={[
          { value: "all", label: "全部讨论" },
          { value: "open", label: "待解答" },
          { value: "resolved", label: "已解决" },
          { value: "mine", label: "我发起的" },
        ]} />
        <span className="grow" />
        <CourseSelect value={course} onChange={setCourse} className="select-auto" />
        <SearchInput value={query} onChange={setQuery} placeholder="搜索讨论" />
      </div>

      <State q={q}>
        {list.length ? (
          <div className="col">
            {list.map((d) => (
              <button className="card discussion-item" key={d.id} onClick={() => setParams({ id: d.id })}>
                <Avatar name={d.author_name} size={38} />
                <span className="grow">
                  <span className="row wrap gap-sm">
                    <strong>{d.title}</strong>
                    {d.resolved ? <Badge tone="green">已解决</Badge> : <Badge tone="amber">待解答</Badge>}
                  </span>
                  <span className="discussion-excerpt line-2">{String(d.content || "").replace(/[#>*`$]/g, "")}</span>
                  <span className="task-meta">
                    <span>{d.author_name}</span>
                    {d.author_role && d.author_role !== "student" && <Badge tone="blue">{roleLabels[d.author_role]}</Badge>}
                    <span>{d.course_name}</span>
                    <span>{relativeTime(d.created_at)}</span>
                  </span>
                </span>
                <span className="discussion-count"><MessageCircle size={15} />{arr(d.replies).length}</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="card"><Empty icon={<MessagesSquare size={26} />} title="暂无讨论" description="发起一个讨论，和教师、同学一起解决问题。" action={courses.length > 0 && <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} />发起讨论</button>} /></div>
        )}
      </State>

      {selected && (
        <Modal title={selected.title} onClose={() => setParams({ id: null }, true)} size="lg">
          <div className="col gap-lg">
            <div className="discussion-post">
              <div className="row between wrap">
                <div className="row gap-sm">
                  <Avatar name={selected.author_name} size={30} />
                  <strong>{selected.author_name}</strong>
                  <Badge tone={selected.author_role === "student" ? "default" : "blue"}>{roleLabels[selected.author_role] || "成员"}</Badge>
                  <span className="muted small">{selected.course_name} · {formatDate(selected.created_at)}</span>
                </div>
                <div className="row gap-xs">
                  {(staff || selected.user_id === user.id) && (
                    <button className="btn btn-sm" disabled={busy} onClick={() => void run("discussions.resolve", { id: selected.id, resolved: !selected.resolved }, selected.resolved ? "已重新打开讨论" : "已标记为解决")}>
                      {selected.resolved ? <><RotateCcw size={14} />重新打开</> : <><CheckCircle2 size={14} />标记为已解决</>}
                    </button>
                  )}
                  {(staff || selected.user_id === user.id) && (
                    <button className="icon-btn" aria-label="删除讨论" onClick={async () => {
                      if (await remove("discussions.delete", { id: selected.id }, "删除讨论", "删除后，这条讨论及所有回复都将无法恢复。"))
                        setParams({ id: null }, true);
                    }}><Trash2 size={15} /></button>
                  )}
                </div>
              </div>
              <Markdown>{selected.content}</Markdown>
            </div>

            <div>
              <h3 className="subheading">回复（{arr(selected.replies).length}）</h3>
              {arr(selected.replies).length ? (
                <div className="reply-list">
                  {arr(selected.replies).map((r) => (
                    <div className="reply" key={r.id}>
                      <Avatar name={r.author_name} size={30} />
                      <div className="grow">
                        <div className="row gap-sm">
                          <strong>{r.author_name}</strong>
                          {r.author_role !== "student" && <Badge tone="blue">{roleLabels[r.author_role] || "教师"}</Badge>}
                          <span className="muted small">{relativeTime(r.created_at)}</span>
                          <span className="grow" />
                          {(staff || r.user_id === user.id) && <button className="icon-btn tiny" aria-label="删除回复" onClick={() => void remove("discussions.delete", { id: r.id }, "删除回复", "确定删除这条回复吗？")}><Trash2 size={13} /></button>}
                        </div>
                        <Markdown>{r.content}</Markdown>
                      </div>
                    </div>
                  ))}
                </div>
              ) : <p className="muted small">还没有回复，来发表第一条回复吧。</p>}
            </div>

            <div className="col gap-sm">
              <textarea className="textarea" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="写下你的回复…" aria-label="回复内容" />
              <div className="row end">
                <Button className="btn-primary" loading={busy} disabled={!reply.trim()} onClick={async () => {
                  const r = await run("discussions.save", { course_id: selected.course_id, parent_id: selected.id, content: reply.trim() }, "回复已发布");
                  if (r) setReply("");
                }}><Send size={15} />发表回复</Button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {creating && <NewDiscussion initialCourse={course || courses[0]?.id || ""} onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewDiscussion({ initialCourse, onClose }: { initialCourse: string; onClose: () => void }) {
  const { courses } = useApp();
  const [form, setForm] = useState({ course_id: initialCourse, title: "", content: "" });
  const { busy, run } = useActions();
  return (
    <Modal title="发起讨论" onClose={onClose}>
      <form className="form-stack" onSubmit={async (e) => {
        e.preventDefault();
        if (await run("discussions.save", form, "讨论已发布")) onClose();
      }}>
        <Field label="所属课程" required><select className="select" required value={form.course_id} onChange={(e) => setForm({ ...form, course_id: e.target.value })}>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="标题" required><input className="input" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="用一句话描述你的问题" /></Field>
        <Field label="详细内容" required><textarea className="textarea" required rows={6} value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} /></Field>
        <div className="form-footer"><button type="button" className="btn" onClick={onClose}>取消</button><Button type="submit" className="btn-primary" loading={busy}>发布讨论</Button></div>
      </form>
    </Modal>
  );
}
