"use client";

import { useState } from "react";
import {
  ArrowRight, CircleHelp, Library, NotebookPen, Search, ArrowUpRight, BookOpen, CalendarDays, CheckCircle2, ClipboardCheck,
  ClipboardList, Clock, FileText, GraduationCap, Megaphone, Sparkles, Users,
  BookMarked, Activity, ChevronRight, Play,
} from "lucide-react";
import { formatDate, kindLabels } from "../shared/api";
import {
  arr, Badge, courseColor, dueText, Empty, FileIcon, fmt, isOverdue, num,
  Progress, relativeTime, Section, State, Stat, Status, textOf, toDate, useData,
} from "../shared/ui";
import { attemptDone, studentHomeworkDone, useApp } from "./context";
import { lazyView } from "../shared/lazy";
import { CourseCard } from "./CourseCard";

const Enrollment = lazyView(() => import("./Enrollment").then((m) => m.default), null);

const activityLabels: Record<string, string> = {
  read: "阅读资料", reading: "阅读资料", file_read: "阅读资料", files_read: "阅读资料",
  homework_submit: "提交作业", submit_homework: "提交作业", homework: "完成作业",
  assessment_submit: "完成测评", assessment: "完成测评", grade: "批改作业",
  homework_grade: "批改作业", upload: "上传资料", file_upload: "上传资料",
  note: "记录笔记", notes: "记录笔记", login: "登录", join_class: "加入班级",
  discussion: "参与讨论", course_create: "创建课程", homework_publish: "发布作业",
  assessment_publish: "发布测评", practice: "自主练习",
};

export function activityText(a: any): { title: string; detail: string } {
  if (typeof a === "string") return { title: a, detail: "" };
  let detail = a.detail ?? a.content ?? "";
  if (typeof detail === "string" && detail.startsWith("{")) {
    try { detail = JSON.parse(detail); } catch {}
  }
  const parsed = detail && typeof detail === "object" ? textOf(detail) : String(detail || "");
  const title = a.title || activityLabels[a.type] || (/[\u4e00-\u9fff]/.test(String(a.type || "")) ? a.type : "");
  if (title) return { title, detail: parsed };
  return { title: parsed || "学习记录", detail: "" };
}

export default function Dashboard() {
  const { user } = useApp();
  if (user.status && user.status !== "active") return <Enrollment />;
  return <ActiveDashboard />;
}

function ActiveDashboard() {
  const { user, staff, courses, classes, navigate, ask } = useApp();
  const q = useData("dashboard.get");
  const [search, setSearch] = useState("");
  const d = q.data || {};
  const courseList = d.courses ? arr(d.courses) : courses;
  const homework = arr(d.homework);
  const assessments = arr(d.assessments);
  const announcements = arr(d.announcements);
  const recent = arr(d.recent_files);
  const events = arr(d.events);
  const stats = d.stats || {};

  const pendingHomework = homework.filter((h) =>
    staff ? h.status === "published" && num(h.stats?.submitted) > num(h.stats?.graded) :
      h.status !== "draft" && !studentHomeworkDone(h),
  );
  const toGrade = homework.reduce((s, h) => s + Math.max(0, num(h.stats?.submitted) - num(h.stats?.graded)), 0);
  const pendingAssessments = assessments.filter((a) =>
    staff ? a.status === "draft" : a.status !== "closed" && !attemptDone(a.attempt),
  );

  const deadlines = [
    ...homework
      .filter((h) => h.due_at && h.status === "published" && (staff || !studentHomeworkDone(h)))
      .map((h) => ({ ...h, taskType: "homework" })),
    ...assessments
      .filter((a) => a.due_at && a.status === "published" && (staff || !attemptDone(a.attempt)))
      .map((a) => ({ ...a, taskType: "assessment" })),
  ].sort((a, b) => {
    const at = toDate(a.due_at)?.getTime() || 0;
    const bt = toDate(b.due_at)?.getTime() || 0;
    const now = Date.now();
    if ((at >= now) !== (bt >= now)) return at >= now ? -1 : 1;
    return at >= now ? at - bt : bt - at;
  });

  const continueFile = recent.find((f) => !f.completed) || recent[0];
  const continueCourse =
    courseList.find((c) => c.id === continueFile?.course_id) ||
    courseList.find((c) => num(c.progress) < 100) ||
    courseList[0];

  const hour = new Date().getHours();
  const greeting = hour < 6 ? "夜深了" : hour < 11 ? "早上好" : hour < 13 ? "中午好" : hour < 18 ? "下午好" : "晚上好";
  const today = new Date();
  const dateLabel = today.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" });
  const avgProgress = courseList.length ? Math.round(courseList.reduce((s, c) => s + num(c.progress), 0) / courseList.length) : 0;
  const studentCount = stats.student_count ?? stats.students ?? classes.reduce((s, c) => s + num(c.student_count), 0);
  const upcomingEvents = events
    .filter((e) => !e.done)
    .filter((e) => {
      const t = toDate(e.start_at);
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      return t && t >= start;
    })
    .sort((a, b) => +new Date(a.start_at) - +new Date(b.start_at));

  const openTask = (t: any) => {
    if (t.taskType === "homework") navigate("homework", { id: t.id, course: t.course_id });
    else navigate("assessment", { id: t.id, kind: t.kind, course: t.course_id });
  };

  return (
    <State q={q}>
      <div className="page dashboard">
        <div className="bx-home-top">
          <section className="bx-portal-hero bx-home-hero">
            <div className="bx-portal-copy">
              <span className="bx-eyebrow"><CalendarDays size={14} />{dateLabel}</span>
              <h1>{greeting}，{user.real_name}</h1>
              <p>
                {staff
                  ? toGrade > 0
                    ? `有 ${toGrade} 份作业等待批改，今天也一起陪伴学生进步。`
                    : "课程、班级与教学任务都在这里，开始今天的教学工作吧。"
                  : pendingHomework.length > 0
                    ? `你还有 ${pendingHomework.length} 项作业待完成，可以按课程学习，也可以交给智能助手安排。`
                    : "选择课程开始学习，或让智能助手协助你完成学习任务。"}
              </p>
              <form className="bx-home-search" onSubmit={(e) => { e.preventDefault(); navigate("courses", search.trim() ? { q: search.trim() } : {}); }}>
                <Search size={17} />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索课程、教师或教材" aria-label="搜索课程" />
                <button type="submit" className="btn btn-primary btn-sm">搜索</button>
              </form>
              <div className="row wrap">
                {staff ? (
                  <>
                    <button className="btn" onClick={() => navigate("homework", { create: 1 })}><ClipboardList size={16} />布置作业</button>
                    <button className="btn" onClick={() => navigate("analytics")}><Activity size={16} />查看学情</button>
                  </>
                ) : (
                  <button className="btn" onClick={() => continueFile ? navigate("library", { file: continueFile.id, course: continueFile.course_id }) : continueCourse ? navigate("course", { id: continueCourse.id }) : navigate("classes")}>
                    <Play size={15} fill="currentColor" />{continueFile || continueCourse ? "继续学习" : "加入班级"}
                  </button>
                )}
                <button className="btn" onClick={() => navigate("courses")}><GraduationCap size={16} />课程中心</button>
              </div>
            </div>
          </section>
          <section className="bx-home-agent">
            <div className="bx-home-agent-head">
              <span className="bx-home-agent-icon"><Sparkles size={23} /></span>
              <div><small>全局智能助手</small><h2>智学超级助手</h2></div>
            </div>
            <p>{staff ? "汇总所有课程和班级的教学数据，协助备课、布置任务、批改作业和分析学情。" : "汇总你所有课程的学习资料、作业和测评，协助答疑、制定计划和完成学习任务。"}</p>
            <div className="bx-home-agent-prompts">
              {(user.role === "admin" ? [
                { label: "查看待审核教师申请", prompt: "请列出目前待审核的教师授课申请。" },
                { label: "查看平台用户概况", prompt: "请查询平台用户概况，并列出待审核或已停用的账号。" },
              ] : staff ? [
                { label: "查看今日教学待办", prompt: "请汇总我所有课程今天需要处理的教学任务。" },
                { label: "分析整体学情", prompt: "请分析我所有课程的整体学习情况，并指出需要关注的问题。" },
              ] : [
                { label: "规划今日学习", prompt: "请根据我目前所有课程的学习情况，帮我制定今天的学习计划。" },
                { label: "查看待办任务", prompt: "请汇总我所有课程尚未完成的作业和测评。" },
              ]).map((x) => <button key={x.label} onClick={() => ask({ prompt: x.prompt })}>{x.label}<ArrowUpRight size={13} /></button>)}
            </div>
            <button className="bx-home-agent-enter" onClick={() => navigate("agent")}>进入智能助手<ArrowRight size={16} /></button>
          </section>
        </div>

        <nav className="card bx-home-shortcuts" aria-label="常用功能">
          {[
            { label: "课程中心", desc: "课前到课后", icon: GraduationCap, view: "courses", tone: "blue" },
            { label: staff ? "作业管理" : "我的作业", desc: staff ? "布置与批改" : "提交与反馈", icon: ClipboardList, view: "homework", tone: "amber" },
            { label: "测评中心", desc: "学前与学后", icon: ClipboardCheck, view: "assessment", tone: "teal" },
            { label: "资源库", desc: "课程与个人资料", icon: Library, view: "library", tone: "purple" },
            { label: staff ? "题库管理" : "练习题库", desc: staff ? "管理课程题目" : "巩固知识点", icon: CircleHelp, view: "questions", tone: "blue" },
            { label: staff ? "班级管理" : "我的班级", desc: "班级与成员", icon: Users, view: "classes", tone: "teal" },
            { label: "笔记与卡片", desc: "记录学习要点", icon: NotebookPen, view: "notes", tone: "amber" },
            { label: staff ? "教学分析" : "学习分析", desc: "掌握学习进展", icon: Activity, view: "analytics", tone: "purple" },
          ].map((x) => (
            <button key={x.view} onClick={() => navigate(x.view)}>
              <span className={`list-icon tone-${x.tone}`}><x.icon size={19} /></span>
              <strong>{x.label}</strong><small>{x.desc}</small>
            </button>
          ))}
        </nav>

        {arr(d.workflow).length > 0 && (
          <section className="card" aria-label="待处理事项" style={{ padding: "14px 18px", marginBottom: 16, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <strong style={{ marginRight: 4 }}>待处理事项</strong>
            {arr(d.workflow).map((w: any) => (
              <button key={w.key} className="btn btn-sm" onClick={() => navigate(w.view, w.params)}>
                {w.label}<Badge>{w.count}</Badge>
              </button>
            ))}
          </section>
        )}

        <div className="grid-4 stats-grid">
          {staff ? (
            <>
              <Stat label="授课课程" value={courseList.length} unit="门" icon={<GraduationCap size={19} />} hint={`${courseList.reduce((s, c) => s + num(c.file_count), 0)} 份课程资料`} onClick={() => navigate("courses")} />
              <Stat label="教学班级" value={classes.length} unit="个" icon={<Users size={19} />} tone="teal" hint={`${typeof studentCount === "number" ? studentCount : classes.length} ${typeof studentCount === "number" ? "名学生" : "个班级"}`} onClick={() => navigate("classes")} />
              <Stat label="待批改作业" value={toGrade} unit="份" icon={<ClipboardList size={19} />} tone="amber" hint={`${pendingHomework.length} 项作业有待批改的提交`} onClick={() => navigate("homework", { status: "grading" })} />
              <Stat label="测评草稿" value={pendingAssessments.length} unit="份" icon={<ClipboardCheck size={19} />} tone="purple" hint="审核后可发布给班级" onClick={() => navigate("assessment")} />
            </>
          ) : (
            <>
              <Stat label="在学课程" value={courseList.length} unit="门" icon={<GraduationCap size={19} />} hint={`平均学习进度 ${avgProgress}%`} onClick={() => navigate("courses")} />
              <Stat label="待完成作业" value={pendingHomework.length} unit="项" icon={<ClipboardList size={19} />} tone="amber" hint={`${pendingHomework.filter((h) => isOverdue(h.due_at)).length} 项已超过截止时间`} onClick={() => navigate("homework")} />
              <Stat label="待完成测评" value={pendingAssessments.length} unit="项" icon={<ClipboardCheck size={19} />} tone="teal" hint="检验学习成果，发现知识盲点" onClick={() => navigate("assessment")} />
              <Stat label="待复习错题" value={num(d.wrong_count)} unit="道" icon={<BookMarked size={19} />} tone="purple" hint="针对薄弱知识点巩固练习" onClick={() => navigate("wrong")} />
            </>
          )}
        </div>

        <div className="dashboard-grid">
          <div className="col gap-lg">
            <Section
              title={staff ? "我的授课课程" : "我的课程"}
              action={<button className="text-btn" onClick={() => navigate("courses")}>全部课程<ArrowRight size={14} /></button>}
              flush
            >
              {courseList.length ? (
                <div className="grid-2 dashboard-courses">
                  {courseList.slice(0, 4).map((c: any) => <CourseCard key={c.id} course={c} compact />)}
                </div>
              ) : (
                <Empty
                  icon={<BookOpen size={24} />}
                  title={staff ? "还没有课程" : "还没有加入课程"}
                  description={staff ? "创建课程、导入课程包或申请教授已有课程。" : "申请选课或使用教师提供的邀请码加入班级，即可开始学习。"}
                  action={<button className="btn btn-primary" onClick={() => navigate(staff ? "courses" : "enrollment")}>{staff ? "前往课程中心" : "申请选课"}</button>}
                />
              )}
            </Section>

            <Section title={staff ? "近期教学安排" : "继续学习"} action={<button className="text-btn" onClick={() => navigate(staff ? "assessment" : "library")}>{staff ? "测评中心" : "资源库"}<ArrowRight size={14} /></button>}>
              {staff ? (
                <div className="list">
                  {[...homework.filter((h) => h.status !== "closed").slice(0, 5)].map((h) => {
                    const total = num(h.stats?.total);
                    const submitted = num(h.stats?.submitted);
                    return (
                      <button className="list-row" key={h.id} onClick={() => navigate("homework", { id: h.id, course: h.course_id })}>
                        <span className="list-icon tone-blue"><ClipboardList size={18} /></span>
                        <span className="grow">
                          <strong>{h.title}</strong>
                          <small>{h.course_name} · {h.status === "draft" ? "草稿" : `${submitted}/${total} 人已提交`}</small>
                        </span>
                        <span className="list-progress"><Progress value={total ? submitted / total * 100 : 0} /></span>
                        <Status value={h.status} />
                      </button>
                    );
                  })}
                  {!homework.length && <Empty compact title="暂无作业" description="创建第一份作业并发布给班级。" />}
                </div>
              ) : recent.length ? (
                <div className="list">
                  {recent.slice(0, 5).map((f) => (
                    <button className="list-row" key={f.id} onClick={() => navigate("library", { file: f.id, course: f.course_id })}>
                      <FileIcon file={f} size={18} />
                      <span className="grow">
                        <strong>{f.title}</strong>
                        <small>{[f.course_name, f.chapter].filter(Boolean).join(" · ") || "个人资料"}</small>
                      </span>
                      <span className="muted small hide-mobile">{f.completed ? "已学完" : `读至第 ${f.last_page || 1} 页`}</span>
                      <ChevronRight size={16} className="muted" />
                    </button>
                  ))}
                </div>
              ) : (
                <Empty compact icon={<FileText size={22} />} title="开始你的第一次阅读" description="打开课程资料后，可以在这里继续上次的学习。" action={<button className="btn btn-sm" onClick={() => navigate("library")}>浏览资源库</button>} />
              )}
            </Section>

            <Section title="最近动态">
              {arr(d.activity).length ? (
                <div className="timeline">
                  {arr(d.activity).slice(0, 6).map((a, i) => {
                    const t = activityText(a);
                    return (
                      <div className="timeline-item" key={a.id || i}>
                        <span className="timeline-dot" />
                        <div className="grow">
                          <div><strong>{t.title}</strong>{t.detail && <span className="muted"> · {t.detail}</span>}</div>
                          {a.course_name && <small className="muted">{a.course_name}</small>}
                        </div>
                        <time>{relativeTime(a.created_at)}</time>
                      </div>
                    );
                  })}
                </div>
              ) : <Empty compact title="暂无动态" description="完成阅读、作业或测评后，会在这里留下记录。" />}
            </Section>
          </div>

          <div className="col gap-lg">
            <Section title="即将截止" icon={<Clock size={17} />} action={<button className="text-btn" onClick={() => navigate("calendar")}>日历</button>}>
              {deadlines.length ? (
                <div className="deadline-list">
                  {deadlines.slice(0, 6).map((t) => {
                    const date = toDate(t.due_at)!;
                    const overdue = isOverdue(t.due_at);
                    return (
                      <button className="deadline" key={`${t.taskType}-${t.id}`} onClick={() => openTask(t)}>
                        <span className={`date-tile ${overdue ? "overdue" : ""}`}>
                          <small>{date.getMonth() + 1}月</small><strong>{date.getDate()}</strong>
                        </span>
                        <span className="grow">
                          <strong className="line-2">{t.title}</strong>
                          <small>{t.course_name} · {t.taskType === "homework" ? "作业" : kindLabels[t.kind] || "测评"}</small>
                          <em className={overdue ? "danger-text" : ""}>{dueText(t.due_at)}</em>
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : <Empty compact icon={<CheckCircle2 size={22} />} title="近期没有待截止任务" />}
            </Section>

            <Section title="通知公告" icon={<Megaphone size={17} />} action={<button className="text-btn" onClick={() => navigate("announcements")}>更多</button>}>
              {announcements.length ? (
                <div className="announcement-mini-list">
                  {announcements.slice(0, 4).map((a) => (
                    <button key={a.id} onClick={() => navigate("announcements", { id: a.id, course: a.course_id })}>
                      <strong className="line-2">{a.title}</strong>
                      <span>{a.course_name || a.class_name || "平台公告"} · {formatDate(a.created_at, false)}</span>
                    </button>
                  ))}
                </div>
              ) : <Empty compact title="暂无公告" />}
            </Section>

            <Section title={staff ? "教学日历" : "学习计划"} icon={<CalendarDays size={17} />} action={<button className="text-btn" onClick={() => navigate("calendar")}>查看全部</button>}>
              {upcomingEvents.length ? (
                <div className="list">
                  {upcomingEvents.slice(0, 4).map((e) => (
                    <button className="list-row compact-row" key={e.id} onClick={() => navigate("calendar")}>
                      <span className="course-dot" style={{ background: courseColor(courseList.find((c: any) => c.id === e.course_id)) }} />
                      <span className="grow"><strong>{e.title}</strong><small>{formatDate(e.start_at)}</small></span>
                    </button>
                  ))}
                </div>
              ) : (
                <button className="plan-empty" onClick={() => navigate("calendar")}>
                  <CalendarDays size={18} />
                  <span>安排一项{staff ? "教学" : "学习"}计划</span>
                  <ArrowUpRight size={16} />
                </button>
              )}
            </Section>
          </div>
        </div>
      </div>
    </State>
  );
}
