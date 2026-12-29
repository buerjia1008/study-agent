"use client";

import { ArrowRight, BookOpen, GraduationCap, Library, Users } from "lucide-react";
import { arr, courseColor, cx, num, Progress } from "../shared/ui";
import { useApp } from "./context";

export function CourseCover({ course, small = false }: { course: any; small?: boolean }) {
  const color = courseColor(course);
  const name = String(course.name || "");
  const theme = /概率|统计|数学|代数|微积分/.test(name) ? "math" :
    /管理|经济|营销|金融/.test(name) ? "management" :
    /数据|计算|程序|信息|人工智能/.test(name) ? "data" : "book";
  return (
    <div className={cx("course-cover", "bx-cover", small && "small")} style={{ background: `linear-gradient(125deg, ${color}, ${color}b8)` }}>
      <svg className="course-cover-art" viewBox="0 0 240 140" fill="none" aria-hidden="true">
        <circle cx="190" cy="30" r="80" stroke="white" strokeOpacity=".13" strokeWidth="24" />
        <circle cx="190" cy="30" r="42" stroke="white" strokeOpacity=".15" />
        {theme === "math" ? (
          <g stroke="white" strokeOpacity=".75" strokeWidth="2.2" strokeLinecap="round">
            <path d="M125 112h105M132 116V30" strokeOpacity=".45" />
            <path d="M132 108c25 0 30-70 47-70s23 70 48 70" />
            <path d="M179 40v68" strokeDasharray="3 4" strokeOpacity=".45" />
            <circle cx="179" cy="38" r="4" fill="white" />
          </g>
        ) : theme === "management" ? (
          <g stroke="white" strokeOpacity=".7" strokeWidth="2">
            <path d="M178 48v22m-35 15V70h70v15" />
            <rect x="162" y="28" width="32" height="22" rx="5" fill="white" fillOpacity=".18" />
            <rect x="127" y="85" width="32" height="25" rx="5" fill="white" fillOpacity=".18" />
            <rect x="197" y="85" width="32" height="25" rx="5" fill="white" fillOpacity=".18" />
          </g>
        ) : theme === "data" ? (
          <g>
            <rect x="132" y="78" width="17" height="34" rx="3" fill="white" fillOpacity=".3" />
            <rect x="157" y="60" width="17" height="52" rx="3" fill="white" fillOpacity=".45" />
            <rect x="182" y="68" width="17" height="44" rx="3" fill="white" fillOpacity=".35" />
            <rect x="207" y="40" width="17" height="72" rx="3" fill="white" fillOpacity=".55" />
            <path d="M130 65l29-20 27 8 34-30" stroke="white" strokeOpacity=".8" strokeWidth="2" strokeLinecap="round" />
          </g>
        ) : (
          <g>
            <path d="M130 55c20-8 35-5 48 5 13-10 28-13 48-5v53c-20-8-35-5-48 5-13-10-28-13-48-5V55z" fill="white" fillOpacity=".16" stroke="white" strokeOpacity=".65" strokeWidth="2" strokeLinejoin="round" />
            <path d="M178 60v53" stroke="white" strokeOpacity=".65" strokeWidth="2" />
            <path d="M142 70l24 2M142 81l24 2M190 72l24-2M190 83l24-2" stroke="white" strokeOpacity=".5" strokeWidth="2" strokeLinecap="round" />
          </g>
        )}
      </svg>
      <span className="course-cover-code">{course.code || course.department || "课程"}</span>
      {!small && course.enrollment && <span className="bx-cover-type">{course.enrollment === "required" ? "必修" : "选修"}</span>}
      {!small && <span className="course-cover-name">{course.name}</span>}
    </div>
  );
}

export function CourseCard({ course, compact = false }: { course: any; compact?: boolean }) {
  const { navigate, staff } = useApp();
  const enter = () => navigate("course", { id: course.id });
  const progress = Math.round(num(course.progress));
  return (
    <article className={cx("course-card", "bx-course-card", compact && "compact")}>
      <button className="bx-cover-button" onClick={enter} aria-label={`进入课程：${course.name}`}>
        <CourseCover course={course} small={compact} />
      </button>
      <div className="course-card-body">
        <div className="row between">
          <h3><button className="bx-title-button" onClick={enter}>{course.name}</button></h3>
          {!compact && course.credits != null && <span className="bx-credit">{course.credits} 学分</span>}
        </div>
        <div className="bx-course-teacher">
          <GraduationCap size={14} /><span>{course.teacher_name || "授课教师"}</span>
          {course.department && <><i /> <span className="truncate" title={course.department}>{course.department}</span></>}
        </div>
        {!compact && <p className="line-2">{course.description || "进入课程，查看章节内容与学习资料。"}</p>}
        {!compact && course.textbook && <div className="bx-course-textbook" title={course.textbook}><BookOpen size={13} /><span className="truncate">{course.textbook}</span></div>}
        <div className="course-card-meta">
          <span>{num(course.chapter_count)} 章</span>
          <span>{num(course.file_count)} 份资料</span>
          <span>{staff ? `${num(course.student_count)} 名学生` : `${num(course.question_count)} 道题目`}</span>
          {!compact && course.hours != null && <span>{course.hours} 学时</span>}
        </div>
        {!compact && arr(course.classes).length > 0 && (
          <div className="bx-course-classes"><Users size={13} /><span className="truncate">{arr(course.classes).map((c) => c.name).join("、")}</span></div>
        )}
        <div className="course-card-progress">
          <div className="row between"><span>{staff ? "课程学习进度" : "学习进度"}</span><strong>{progress}%</strong></div>
          <Progress value={course.progress} color={courseColor(course)} />
        </div>
        <div className="bx-course-actions">
          <button className="btn btn-primary btn-sm grow" onClick={enter}>{staff ? "进入课程" : progress > 0 ? "继续学习" : "开始学习"}<ArrowRight size={14} /></button>
          <button className="btn btn-sm" onClick={() => navigate("library", { course: course.id })} aria-label={`${course.name}的资源库`} title="资源库"><Library size={15} />{!compact && "资料"}</button>
        </div>
      </div>
    </article>
  );
}
