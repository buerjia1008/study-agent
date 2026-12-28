import { all, fail, get, insert, now, run, tx, uid, update, type Row } from "../core/db";
import {
  accessibleClasses, accessibleCourses, canTeachClass, classAccess, classStudents, courseAccess,
  isStaff, logActivity, notify, requireStaff, type User,
} from "../core/access";
import { courseIds, courseName, must, ok, text, uniq, userName, type Handlers } from "./util";

function announcementVisible(u: User, a: Row): boolean {
  if (u.role === "admin") {
    return !a.course_id || accessibleCourses(u).some((c) => c.id === a.course_id);
  }
  if (a.course_id && !accessibleCourses(u).some((c) => c.id === a.course_id)) return false;
  if (a.class_id) {
    if (!accessibleClasses(u).some((c) => c.id === a.class_id)) return false;
    if (a.course_id && !get("SELECT 1 FROM class_courses WHERE class_id=? AND course_id=?", [a.class_id, a.course_id])) return false;
  }
  if (!a.course_id && !a.class_id) {
    // Global announcements are visible to the teaching community.
    return true;
  }
  return true;
}

export function listAnnouncements(u: User, p: Row = {}): Row[] {
  if (p.course_id) courseAccess(u, String(p.course_id));
  return all("SELECT * FROM announcements ORDER BY created_at DESC,rowid DESC")
    .filter((a) => announcementVisible(u, a))
    .filter((a) => !p.course_id || a.course_id === p.course_id)
    .filter((a) => !p.class_id || a.class_id === p.class_id)
    .map((a) => ({
      ...a,
      author_name: userName(a.author_id),
      course_name: courseName(a.course_id),
      class_name: a.class_id ? get("SELECT name FROM classes WHERE id=?", [a.class_id])?.name || "" : "",
    }));
}

function discussionView(d: Row): Row {
  const author = get("SELECT real_name,role FROM users WHERE id=?", [d.user_id]);
  return {
    ...d,
    resolved: Boolean(d.resolved),
    author_name: author?.real_name || "",
    author_role: author?.role || "",
    course_name: courseName(d.course_id),
  };
}

export const communityHandlers: Handlers = {
  "notifications.list": (u) =>
    all("SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 200", [u.id]),
  "notifications.read": (u, p) => {
    if (p.id) {
      const n = get("SELECT * FROM notifications WHERE id=? AND user_id=?", [String(p.id), u.id]);
      if (!n) return fail("通知不存在", 404);
      run("UPDATE notifications SET is_read=1 WHERE id=? AND user_id=?", [n.id, u.id]);
    } else run("UPDATE notifications SET is_read=1 WHERE user_id=?", [u.id]);
    return ok({ unread: get("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND is_read=0", [u.id])!.n });
  },
  "announcements.list": (u, p) => listAnnouncements(u, p),
  "announcements.save": (u, p) =>
    tx(() => {
      requireStaff(u);
      const existing = p.id ? must("announcements", p.id, "公告") : null;
      if (existing && u.role !== "admin" && existing.author_id !== u.id) fail("无权修改该公告", 403);
      const courseId = p.course_id !== undefined ? (p.course_id ? String(p.course_id) : null) : existing?.course_id || null;
      const classId = p.class_id !== undefined ? (p.class_id ? String(p.class_id) : null) : existing?.class_id || null;
      if (courseId) courseAccess(u, courseId);
      if (classId) classAccess(u, classId);
      if (!courseId && !classId && u.role !== "admin") fail("请选择公告所属课程或班级");
      if (courseId && classId) {
        const cc = get("SELECT * FROM class_courses WHERE course_id=? AND class_id=?", [courseId, classId]);
        if (!cc) fail("所选班级未开设该课程");
        if (!canTeachClass(u, courseId, classId)) fail("无权向该班级发布公告", 403);
      }
      const title = text(p.title ?? existing?.title, "公告标题", 300);
      const content = text(p.content ?? existing?.content, "公告内容", 20000);
      let id: string;
      if (existing) {
        id = existing.id;
        update("announcements", id, { course_id: courseId, class_id: classId, title, content });
      } else {
        id = uid("an");
        insert("announcements", { id, course_id: courseId, class_id: classId, author_id: u.id, title, content, created_at: now() });
        let recipients: string[] = [];
        if (classId) {
          recipients = classStudents([classId])
            .filter((s) => !courseId || accessibleCourses({ ...s, role: "student" } as User).some((c) => c.id === courseId))
            .map((s) => s.id);
        } else if (courseId) {
          const classIds = all("SELECT class_id FROM class_courses WHERE course_id=?", [courseId])
            .map((r) => r.class_id as string)
            .filter((id) => canTeachClass(u, courseId, id));
          recipients = classStudents(classIds)
            .filter((s) => accessibleCourses({ ...s, role: "student" } as User).some((c) => c.id === courseId))
            .map((s) => s.id);
          recipients.push(...all(
            `SELECT cm.user_id FROM course_members cm JOIN users u ON u.id=cm.user_id
             WHERE cm.course_id=? AND cm.role='student' AND cm.status='approved' AND u.status='active'`,
            [courseId],
          ).map((r) => r.user_id as string));
        } else {
          recipients = all("SELECT id FROM users WHERE status='active' AND id<>?", [u.id]).map((r) => r.id as string);
        }
        notify(
          uniq(recipients),
          "新公告",
          title,
          `/?view=announcements&id=${id}${courseId ? "&course=" + courseId : ""}`,
        );
      }
      return listAnnouncements(u).find((a) => a.id === id);
    }),
  "announcements.delete": (u, p) => {
    requireStaff(u);
    const a = must("announcements", p.id, "公告");
    if (u.role !== "admin" && a.author_id !== u.id) {
      const c = a.course_id ? get("SELECT owner_id FROM courses WHERE id=?", [a.course_id]) : null;
      if (!c || c.owner_id !== u.id) fail("无权删除该公告", 403);
    }
    run("DELETE FROM announcements WHERE id=?", [a.id]);
    return ok();
  },
  "discussions.list": (u, p) => {
    const cs = courseIds(u, p.course_id);
    if (!cs.length) return [];
    const set = new Set(cs);
    const rows = all("SELECT * FROM discussions ORDER BY created_at DESC,rowid DESC").filter((d) => set.has(d.course_id));
    const query = String(p.query || "").trim().toLowerCase();
    return rows
      .filter((d) => !d.parent_id)
      .map((d) => {
        const replies = rows
          .filter((r) => r.parent_id === d.id)
          .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
          .map(discussionView);
        return { ...discussionView(d), replies, reply_count: replies.length } as Row;
      })
      .filter((d) => !query || [d.title, d.content, d.author_name, ...d.replies.map((r: Row) => r.content)].some((s) => String(s || "").toLowerCase().includes(query)));
  },
  "discussions.save": (u, p) =>
    tx(() => {
      const courseId = text(p.course_id, "课程");
      courseAccess(u, courseId);
      const content = text(p.content, "讨论内容", 20000);
      if (p.id) {
        const d = must("discussions", p.id, "讨论");
        if (d.user_id !== u.id || d.course_id !== courseId) fail("只能编辑自己的讨论", 403);
        update("discussions", d.id, {
          content,
          title: d.parent_id ? "" : text(p.title ?? d.title, "讨论标题", 300),
        });
        return discussionView(must("discussions", d.id));
      }
      let parent: Row | null = null;
      if (p.parent_id) {
        parent = must("discussions", p.parent_id, "讨论");
        if (parent.course_id !== courseId) fail("回复与讨论不属于同一课程", 403);
        if (parent.parent_id) parent = must("discussions", parent.parent_id, "讨论");
      }
      const title = parent ? "" : text(p.title, "讨论标题", 300);
      const id = uid("dis");
      insert("discussions", {
        id, course_id: courseId, user_id: u.id, parent_id: parent?.id || null,
        title, content, resolved: 0, created_at: now(),
      });
      if (parent) {
        const participants = uniq([
          parent.user_id,
          ...all("SELECT user_id FROM discussions WHERE parent_id=?", [parent.id]).map((r) => r.user_id as string),
        ]).filter((id) => id !== u.id && get("SELECT id FROM users WHERE id=? AND status='active'", [id]));
        notify(participants, "讨论有新回复", `${u.real_name} 回复了《${parent.title}》`, `/?view=discussions&course=${courseId}`);
      } else if (u.role === "student") {
        const teachers = all(
          `SELECT owner_id AS id FROM courses WHERE id=?
           UNION SELECT teacher_id FROM class_courses WHERE course_id=?
           UNION SELECT user_id FROM course_members WHERE course_id=? AND role='teacher' AND status='approved'`,
          [courseId, courseId, courseId],
        ).map((r) => r.id as string);
        notify(teachers, "课程有新提问", `${u.real_name} 发起了讨论《${title}》`, `/?view=discussions&course=${courseId}`);
      }
      logActivity(u, "discussion", parent ? `回复了讨论《${parent.title}》` : `发起了讨论《${title}》`, courseId);
      return discussionView(must("discussions", id));
    }),
  "discussions.resolve": (u, p) => {
    const d = must("discussions", p.id, "讨论");
    courseAccess(u, d.course_id);
    if (!isStaff(u) && d.user_id !== u.id) fail("只有发帖人或教师可以标记讨论", 403);
    if (d.parent_id) fail("只能将讨论主题标记为已解决");
    const resolved = p.resolved === undefined ? !d.resolved : Boolean(p.resolved);
    update("discussions", d.id, { resolved });
    if (resolved && !d.resolved && d.user_id !== u.id)
      notify([d.user_id], "讨论已解决", `《${d.title}》已被标记为已解决`, `/?view=discussions&course=${d.course_id}`);
    return discussionView(must("discussions", d.id));
  },
  "discussions.delete": (u, p) =>
    tx(() => {
      const d = must("discussions", p.id, "讨论");
      courseAccess(u, d.course_id);
      if (!isStaff(u) && d.user_id !== u.id) fail("无权删除该讨论", 403);
      run("DELETE FROM discussions WHERE id=? OR parent_id=?", [d.id, d.id]);
      return ok();
    }),
};
