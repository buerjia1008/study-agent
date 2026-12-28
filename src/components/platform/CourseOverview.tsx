"use client";

import { ArrowRight, BookOpen, BookOpenCheck, Brain, CheckCircle2, ChevronRight, ClipboardCheck, ClipboardList, Library, MessagesSquare, Network, Plus } from "lucide-react";
import { arr, Empty, Section, cx, num, textOf, useData } from "../shared/ui";
import { studentHomeworkDone, useApp } from "./context";

export default function CourseOverview({ data, homework, onAddChapter }: { data: any; homework: any[]; onAddChapter: () => void }) {
  const { navigate, staff } = useApp();
  const course = data.course;
  const id = course.id;
  const c = { course: id };
  const chapters = arr(data.chapters);
  const previews = useData("preview.list", { course_id: id });
  const hub = useData("assessments.chapters", { course_id: id });
  const ps = arr(previews.data?.chapters);
  const hs = arr(hub.data?.chapters);
  const files = chapters.flatMap((ch) => arr(ch.files));
  const previewDone = ps.filter((p) => p.completed).length;
  const contentDone = files.filter((f) => f.completed).length;
  const hwDone = homework.filter(studentHomeworkDone).length;
  const phaseDone = (kind: "pre" | "post") => hs.filter((h) => h[kind]?.result).length;
  const ability = hub.data?.ability;
  const ratio = (a: number, b: number) => b ? `${a}/${b} 章已完成` : "暂无章节";
  const previewCount = ps.reduce((n, p) => n + num(p.completed_students), 0);
  const previewTotal = ps.reduce((n, p) => n + num(p.student_count), 0);

  const groups = [
    {
      title: "课前", subtitle: "了解基础，提前准备", tone: "blue",
      items: [
        { title: "学前测评", icon: ClipboardCheck, desc: "检测已有基础，确定学习重点", meta: staff ? `${chapters.length} 个章节测评` : ratio(phaseDone("pre"), chapters.length), go: () => navigate("assessment", { ...c, kind: "pre" }) },
        { title: "课前预习", icon: BookOpen, desc: "阅读资料，记录预习笔记与疑问", meta: staff ? (previewTotal ? `${previewCount}/${previewTotal} 人次已完成` : `${chapters.length} 个章节预习`) : ratio(previewDone, chapters.length), go: () => navigate("course", { id, tab: "preview" }) },
      ],
    },
    {
      title: "课中", subtitle: "按章学习，建立知识体系", tone: "purple",
      items: [
        { title: "课程内容", icon: BookOpenCheck, desc: "按章节阅读课件与学习资料", meta: staff ? `${chapters.length} 个章节 · ${files.length} 份资料` : `${contentDone}/${files.length} 份资料已学完`, go: () => navigate("course", { id, tab: "content" }) },
        { title: "知识结构", icon: Network, desc: "梳理章节与知识点之间的联系", meta: `${num(course.knowledge_count)} 个知识点`, go: () => navigate("course", { id, tab: "knowledge" }) },
      ],
    },
    {
      title: "课后", subtitle: "巩固知识，检验学习效果", tone: "teal",
      items: [
        { title: staff ? "作业管理" : "课程作业", icon: ClipboardList, desc: staff ? "发布作业并批改学生提交" : "运用所学知识，提交作业", meta: staff ? `${homework.length} 项作业` : `${hwDone}/${homework.length} 项已提交`, go: () => navigate("homework", c) },
        { title: "学后测评", icon: CheckCircle2, desc: "检验掌握程度，对比学前结果", meta: staff ? `${chapters.length} 个章节测评` : ratio(phaseDone("post"), chapters.length), go: () => navigate("assessment", { ...c, kind: "post" }) },
        { title: "能力测评", icon: Brain, desc: "综合考查整门课程的知识应用", meta: !staff && ability?.result?.score != null ? `最近成绩 ${ability.result.score} 分` : "课程综合评估", go: () => navigate("assessment", { ...c, kind: "ability" }) },
        { title: "课程问答", icon: MessagesSquare, desc: "与教师和同学交流课程问题", meta: "进入讨论区", go: () => navigate("discussions", c) },
      ],
    },
  ];

  return (
    <div className="col gap-lg">
      <Section title={staff ? "教学流程" : "学习流程"} subtitle="按照课前、课中、课后的顺序推进，各章节可以分别完成">
        <div className="bx-phases">
          {groups.map((g, i) => (
            <div className={`bx-phase tone-${g.tone}`} key={g.title}>
              <div className="bx-phase-head">
                <span className="bx-phase-number">{i + 1}</span>
                <div><h3>{g.title}</h3><p>{g.subtitle}</p></div>
              </div>
              <div className="bx-phase-items">
                {g.items.map((item) => (
                  <button key={item.title} className="bx-phase-item" onClick={item.go}>
                    <item.icon size={17} />
                    <span className="grow"><strong>{item.title}</strong><small>{item.desc}</small><em>{item.meta}</em></span>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="bx-phase-resources">
          <span className="list-icon tone-amber"><Library size={19} /></span>
          <div className="grow"><strong>4. 课程资源库</strong><p className="muted small">{num(course.file_count)} 份课程资料 · {num(course.question_count)} 道题目，供各个学习阶段使用</p></div>
          <button className="btn btn-sm" onClick={() => navigate("questions", c)}>{staff ? "题库管理" : "练习题库"}</button>
          <button className="btn btn-sm btn-primary" onClick={() => navigate("library", c)}>打开资源库<ArrowRight size={14} /></button>
        </div>
      </Section>

      <Section title="章节学习进度" subtitle="每个章节依次完成课前、课中和课后学习" action={<button className="text-btn" onClick={() => navigate("course", { id, tab: "content" })}>课程内容<ArrowRight size={14} /></button>}>
        {chapters.length ? (
          <div className="table-wrap">
            <table className="table bx-chapter-table">
              <thead><tr><th>章节</th><th>学前测评</th><th>课前预习</th><th>课程内容</th><th>学后测评</th></tr></thead>
              <tbody>
                {chapters.map((ch, i) => {
                  const p = ps.find((x) => x.id === ch.id);
                  const h = hs.find((x) => x.id === ch.id);
                  const cf = arr(ch.files);
                  const done = cf.filter((f) => f.completed).length;
                  const assessment = (kind: "pre" | "post") => {
                    const a = h?.[kind];
                    let label = staff ? "查看" : "开始";
                    let tone = "default";
                    if (staff && a) {
                      label = `${num(a.completed_count)}/${num(a.student_count)} 人`;
                    } else if (a?.active) { label = "继续作答"; tone = "amber"; }
                    else if (a?.result) { label = a.result.score != null ? `${a.result.score} 分` : "已完成"; tone = "green"; }
                    return <button className={cx("bx-step-link", `step-${tone}`)} onClick={() => navigate("assessment", { ...c, kind, chapter: ch.id })}>{label}</button>;
                  };
                  return (
                    <tr key={ch.id}>
                      <td><button className="bx-chapter-name" onClick={() => navigate("course", { id, tab: "content", chapter: ch.id })}><span className="chapter-index small-index">{i + 1}</span><span><strong>{ch.title}</strong><small>{arr(ch.knowledge_points).map(textOf).slice(0, 3).join("、") || `${cf.length} 份资料`}</small></span></button></td>
                      <td>{assessment("pre")}</td>
                      <td><button className={cx("bx-step-link", p?.completed && !staff && "step-green", p?.started && !p?.completed && !staff && "step-amber")} onClick={() => navigate("course", { id, tab: "preview", chapter: ch.id })}>
                        {staff ? (p ? `${num(p.completed_students)}/${num(p.student_count)} 人` : "查看") : p?.completed ? "已完成" : p?.started ? "继续预习" : "开始预习"}
                      </button></td>
                      <td><button className="bx-step-link" onClick={() => navigate("course", { id, tab: "content", chapter: ch.id })}>{staff ? `${cf.length} 份资料` : cf.length ? `${done}/${cf.length} 已学` : "暂无资料"}</button></td>
                      <td>{assessment("post")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty compact title="暂无章节" action={staff && <button className="btn btn-sm" onClick={onAddChapter}><Plus size={14} />添加章节</button>} />}
      </Section>
      <Section title="课程信息">
        <dl className="bx-info-grid">
          <div><dt>授课教师</dt><dd>{course.teacher_name || "—"}</dd></div>
          <div><dt>开课院系</dt><dd>{course.department || "—"}</dd></div>
          <div><dt>课程代码</dt><dd>{course.code || "—"}</dd></div>
          <div><dt>学分与学时</dt><dd>{[course.credits != null ? `${course.credits} 学分` : "", course.hours != null ? `${course.hours} 学时` : ""].filter(Boolean).join(" · ") || "—"}</dd></div>
          <div><dt>开课学期</dt><dd>{arr(course.terms).join("、") || "—"}</dd></div>
          <div><dt>课程性质</dt><dd>{course.enrollment === "required" ? "必修课" : course.enrollment === "elective" ? "选修课" : "—"}</dd></div>
          <div><dt>上课安排</dt><dd>{course.schedule || "—"}</dd></div>
          <div><dt>授课班级</dt><dd>{arr(data.classes).map((cl) => cl.name).join("、") || "—"}</dd></div>
          <div className="bx-info-wide"><dt>参考教材</dt><dd>{course.textbook || "—"}</dd></div>
        </dl>
      </Section>
    </div>
  );
}
