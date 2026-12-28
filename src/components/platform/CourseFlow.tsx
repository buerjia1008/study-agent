"use client";

import {
  BookOpen, BookOpenCheck, Brain, CheckCircle2, ClipboardCheck,
  ClipboardList, Library, MessagesSquare, Network, Home, CircleHelp,
} from "lucide-react";
import type { NavParams } from "../shared/api";
import { cx } from "../shared/ui";
import { useApp } from "./context";

export function CourseFlow({ courseId, active }: { courseId: string; active: string }) {
  const { navigate, staff } = useApp();
  const c = { course: courseId };
  const groups: { title?: string; items: { key: string; label: string; icon: any; view: string; params: NavParams }[] }[] = [
    { items: [{ key: "", label: "课程概览", icon: Home, view: "course", params: { id: courseId } }] },
    {
      title: "1. 课前",
      items: [
        { key: "pre", label: "学前测评", icon: ClipboardCheck, view: "assessment", params: { ...c, kind: "pre" } },
        { key: "preview", label: "课前预习", icon: BookOpen, view: "course", params: { id: courseId, tab: "preview" } },
      ],
    },
    {
      title: "2. 课中",
      items: [
        { key: "content", label: "课程内容", icon: BookOpenCheck, view: "course", params: { id: courseId, tab: "content" } },
        { key: "knowledge", label: "知识结构", icon: Network, view: "course", params: { id: courseId, tab: "knowledge" } },
      ],
    },
    {
      title: "3. 课后",
      items: [
        { key: "homework", label: staff ? "作业管理" : "课程作业", icon: ClipboardList, view: "homework", params: c },
        { key: "post", label: "学后测评", icon: CheckCircle2, view: "assessment", params: { ...c, kind: "post" } },
        { key: "ability", label: "能力测评", icon: Brain, view: "assessment", params: { ...c, kind: "ability" } },
        { key: "qa", label: "课程问答", icon: MessagesSquare, view: "discussions", params: c },
      ],
    },
    {
      title: "4. 资源库",
      items: [
        { key: "library", label: "课程资料", icon: Library, view: "library", params: c },
        { key: "questions", label: staff ? "题库管理" : "练习题库", icon: CircleHelp, view: "questions", params: c },
      ],
    },
  ];
  return (
    <nav className="card bx-course-flow" aria-label="课程学习流程">
      {groups.map((g, i) => (
        <div className="bx-flow-group" key={g.title || i}>
          {g.title && <span className="bx-flow-title">{g.title}</span>}
          <div className="bx-flow-items">
            {g.items.map((item) => (
              <button key={item.key} className={cx("bx-flow-item", active === item.key && "active")} aria-current={active === item.key ? "page" : undefined}
                onClick={() => navigate(item.view, item.params)}>
                <item.icon size={14} />{item.label}
              </button>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}
