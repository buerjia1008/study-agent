import { all, get, getDb, insert, now, run, tx, uid, type Row } from "../core/db";
import { hashPassword } from "../core/access";
import { ensureRagSchema, scheduleEmbedding } from "./rag";
import { installPack, loadPacks } from "./sources";
import { standardizeExistingData } from "./cleanup";
import { gradeAll, questionFromRow, percent, type Question } from "./questions";
import { applyWrong, backfillGradingJson, finalScore, initialGrading } from "./grading-core";
import { ensureGradingSchema } from "./grading-schema";
import { days, J } from "./util";

const g = globalThis as unknown as { __platformInitialized?: boolean };

export function ensurePlatformSchema() {
  ensureRagSchema();
  ensureGradingSchema();
  getDb().exec(`
    CREATE INDEX IF NOT EXISTS idx_submissions_user ON submissions(user_id);
    CREATE INDEX IF NOT EXISTS idx_attempts_assessment ON attempts(assessment_id,user_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id,is_read);
    CREATE INDEX IF NOT EXISTS idx_activity_user ON activity(user_id,created_at);
    CREATE INDEX IF NOT EXISTS idx_activity_time ON activity(created_at);
    CREATE INDEX IF NOT EXISTS idx_members_user ON class_members(user_id,status);
    CREATE INDEX IF NOT EXISTS idx_class_courses_course ON class_courses(course_id);
    CREATE INDEX IF NOT EXISTS idx_class_courses_teacher ON class_courses(teacher_id);
    CREATE INDEX IF NOT EXISTS idx_users_no ON users(student_no);
    CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
    CREATE INDEX IF NOT EXISTS idx_chapters_course ON chapters(course_id);
    CREATE INDEX IF NOT EXISTS idx_kp_course ON knowledge_points(course_id);
    CREATE INDEX IF NOT EXISTS idx_files_owner ON files(owner_id);
    CREATE INDEX IF NOT EXISTS idx_homework_course ON homework(course_id);
    CREATE INDEX IF NOT EXISTS idx_assessments_course ON assessments(course_id);
    CREATE INDEX IF NOT EXISTS idx_attempts_user ON attempts(user_id,assessment_id);
    CREATE INDEX IF NOT EXISTS idx_wrong_course ON wrong_questions(course_id,mastered);
    CREATE INDEX IF NOT EXISTS idx_notes_user ON notes(user_id);
    CREATE INDEX IF NOT EXISTS idx_reading_file ON reading(file_id,completed);
    CREATE INDEX IF NOT EXISTS idx_notifications_time ON notifications(user_id,created_at);
    CREATE INDEX IF NOT EXISTS idx_discussions_course ON discussions(course_id);
    CREATE INDEX IF NOT EXISTS idx_discussions_parent ON discussions(parent_id);
    CREATE INDEX IF NOT EXISTS idx_events_user ON events(user_id,start_at);
    CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id,updated_at);
    CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id);
    CREATE INDEX IF NOT EXISTS idx_cards_user ON flashcards(user_id);
    CREATE INDEX IF NOT EXISTS idx_appeals_status ON grade_appeals(status);
    CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at);
  `);
}

export function ensureInit(): void {
  if (g.__platformInitialized) return;
  ensurePlatformSchema();
  const existing = get("SELECT COUNT(*) AS n FROM users")!.n;
  if (!existing) {
    tx(() => {
      if (get("SELECT COUNT(*) AS n FROM users")!.n) return;
      initialize();
    });
  }
  standardizeExistingData();
  backfillGradingJson();
  g.__platformInitialized = true;
  scheduleEmbedding();
}

function initialize() {
  const created = days(-21);
  const teacherHash = hashPassword("teacher123");
  const studentHash = hashPassword("student123");
  const adminHash = hashPassword("admin123");
  const teacher = "u_teacher";
  const student = "u_student";

  const addUser = (id: string, username: string, password: string, name: string, role: string, no = "", department = "信息与管理学院") =>
    insert("users", {
      id, username, password_hash: password, real_name: name, role,
      student_no: no, department, created_at: created,
    });
  addUser(teacher, "teacher", teacherHash, "林老师", "teacher");
  addUser(student, "student", studentHash, "陈同学", "student", "20260001");
  addUser("u_admin", "admin", adminHash, "系统管理员", "admin", "", "教务处");

  const simulated = [
    ["王予安", "class_1"],
    ["赵清和", "class_1"],
    ["刘沐白", "class_1"],
    ["周南星", "class_2"],
    ["许知远", "class_2"],
    ["沈嘉树", "class_2"],
    ["顾云舒", "class_3"],
    ["陆景明", "class_3"],
  ];
  const classes = [
    ["class_1", "数据科学 2026 级 1 班", "数据科学", "ZX2026A", 0],
    ["class_2", "数据科学 2026 级 2 班", "数据科学", "ZX2026B", 0],
    ["class_3", "工商管理 2026 级 1 班", "工商管理", "ZX2026C", 1],
  ];
  for (const [id, name, major, code, approval] of classes) {
    insert("classes", {
      id, name, grade: "2026", major, term: "2026—2027 学年第一学期",
      invite_code: code, owner_id: teacher,
      description: `${major}专业教学班，开展课堂学习、课后练习与课程讨论。`,
      require_approval: approval, created_at: created,
    });
  }
  run("INSERT INTO class_members(class_id,user_id,status,joined_at) VALUES (?,?,?,?)", ["class_1", student, "active", created]);
  simulated.forEach(([name, cls], i) => {
    const id = `u_sim_${i + 1}`;
    addUser(id, `student${String(i + 2).padStart(2, "0")}`, studentHash, name, "student", `2026${String(i + 2).padStart(4, "0")}`, cls === "class_3" ? "经济管理学院" : "信息与管理学院");
    run("INSERT INTO class_members(class_id,user_id,status,joined_at) VALUES (?,?,?,?)", [cls, id, "active", created]);
  });

  const packs = loadPacks();
  const initial = packs.filter((p) => p.initial);
  for (const pack of initial) {
    const c = installPack(pack, teacher, { preferredId: pack.id });
    run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES (?,?)", [`pack:${pack.id}:${teacher}`, c.id]);
    const targets =
      c.id === "dav" ? ["class_1", "class_2", "class_3"] :
      c.id === "prob" ? ["class_1", "class_2"] :
      c.id === "mgmt" ? ["class_1", "class_3"] : ["class_1"];
    for (const cls of targets)
      run("INSERT INTO class_courses(class_id,course_id,teacher_id) VALUES (?,?,?)", [cls, c.id, teacher]);
    seedCourseActivity(c, targets, teacher);
  }

  // A pending join request gives the teacher an approval workflow to review.
  addUser("u_sim_pending", "student10", studentHash, "苏晚晴", "student", "20260010");
  run("INSERT INTO class_members(class_id,user_id,status,joined_at) VALUES (?,?,?,?)", ["class_3", "u_sim_pending", "pending", days(-1)]);

  insert("announcements", {
    id: uid("an"), course_id: null, class_id: null, author_id: teacher,
    title: "本学期课程学习安排",
    content: "同学们好！请按照课程章节阅读资料，完成每周作业，并在截止日期前检查提交内容。遇到问题可以在课程讨论区提问，也可以整理成笔记后在答疑时间交流。",
    created_at: days(-3),
  });
  run("INSERT OR REPLACE INTO platform_meta(key,value) VALUES ('initialized_at',?)", [now()]);
}

function seedCourseActivity(c: Row, classes: string[], teacher: string) {
  const cid = c.id as string;
  const students = all(
    `SELECT DISTINCT u.* FROM users u JOIN class_members m ON m.user_id=u.id
     WHERE m.status='active' AND m.class_id IN (${classes.map(() => "?").join(",")}) ORDER BY u.student_no`,
    classes,
  );
  const chapters = all("SELECT * FROM chapters WHERE course_id=? ORDER BY sort_order", [cid]);
  const files = all("SELECT id,title,chapter FROM files WHERE course_id=? AND kind='course' AND visibility='course' ORDER BY rowid", [cid]);
  const bank = all("SELECT * FROM questions WHERE course_id=? AND status='public' ORDER BY rowid", [cid]).map(questionFromRow);
  const objective = bank.filter((q) => q.type !== "essay");
  const essays = bank.filter((q) => q.type === "essay");
  const abilities = [0.82, 0.95, 0.68, 0.76, 0.58, 0.88, 0.72, 0.91, 0.63];

  const pick = (offset: number, count: number, source = objective): Question[] => {
    if (!source.length) return [];
    const out: Question[] = [];
    for (let i = 0; i < Math.min(count, source.length); i++) {
      // Spread questions across the bank while keeping selections deterministic.
      const idx = (offset + i * Math.max(1, Math.floor(source.length / Math.max(count, 1)))) % source.length;
      let q = source[idx];
      if (out.some((x) => x.id === q.id)) q = source.find((x) => !out.some((y) => y.id === x.id))!;
      out.push({ ...q });
    }
    return out;
  };
  const wrongAnswer = (q: Question): string => {
    if (q.type === "single") return Object.keys(q.options).find((k) => k !== q.answer) || "";
    if (q.type === "multi") return Object.keys(q.options).find((k) => !q.answer.split(",").includes(k)) || Object.keys(q.options)[0] || "";
    if (q.type === "judge") return q.answer === "正确" ? "错误" : "正确";
    if (q.type === "fill") return "不确定";
    return "还需要进一步整理相关概念。";
  };
  const answerSet = (qs: Question[], si: number, variant: number, bonus = 0) => {
    const answers: Record<string, string> = {};
    qs.forEach((q, qi) => {
      const threshold = Math.min(0.98, abilities[si % abilities.length] + bonus);
      const value = ((si * 7 + qi * 11 + variant * 5 + cid.length * 3) % 20) / 20;
      answers[q.id] = value < threshold ? q.answer : wrongAnswer(q);
    });
    return answers;
  };

  const prompts: Record<string, { title: string; description: string; answer: string }[]> = {
    dav: [
      {
        title: "实验报告：校园数据整理与分析",
        description: "选择一组公开或模拟的校园数据，说明数据字段、清洗步骤和分析目标。提交分析过程，并解释为什么采用这些处理方法。",
        answer: "我整理了一周的图书馆入馆记录，字段包括日期、时段和人数。首先统一日期格式，删除完全重复的记录；对于缺失人数，结合相邻时段检查后使用中位数填补。随后按工作日和周末分组，比较各时段的平均入馆人数。结果显示工作日下午入馆人数较多。",
      },
      {
        title: "图表设计与解读",
        description: "围绕一个具体问题制作或描述一张统计图，说明图表类型、坐标轴、数据来源和主要结论，并指出可能造成误解的地方。",
        answer: "我选择折线图展示连续四周的学习时长。横轴为周次，纵轴为每周学习小时数，数据来自个人学习记录。图中第三周学习时长有所增加，第四周保持稳定。为避免误导，我会标注单位，并说明记录仅代表个人情况。",
      },
    ],
    prob: [
      {
        title: "条件概率与独立性练习",
        description: "完成题目并写出推理过程。请特别说明条件概率、全概率公式和独立性的使用条件。",
        answer: "我先明确样本空间，再根据条件缩小讨论范围。计算条件概率时使用 P(A|B)=P(AB)/P(B)。判断独立性时比较 P(AB) 与 P(A)P(B)，没有把互斥误认为独立。",
      },
      {
        title: "随机变量与数字特征",
        description: "选择一种常见分布，写出它的适用情境、分布表达式、数学期望和方差，并举一个例子。",
        answer: "二项分布描述 n 次独立重复试验中成功的次数。每次成功概率为 p，期望为 np，方差为 np(1-p)。例如连续抛掷十次均匀硬币，正面次数服从 B(10,0.5)。",
      },
    ],
    mgmt: [
      {
        title: "案例分析：课程小组项目复盘",
        description: "结合一次小组合作经历，从计划、组织、领导和控制四个方面分析项目过程，并提出两项改进建议。",
        answer: "项目开始时，小组确定了报告主题和交付时间，并按资料收集、分析和展示分配任务。执行中通过每周例会沟通进度。由于中期没有统一检查格式，最后整合花费了较多时间。建议增加中期检查节点，并提前确定文档规范。",
      },
      {
        title: "团队激励方案设计",
        description: "为一个学生社团设计激励方案，至少运用两种激励理论，并说明实施时需要注意的问题。",
        answer: "我会结合双因素理论和期望理论，先保证成员获得必要的资源和清晰的分工，再通过公开认可、任务授权和能力发展机会增强激励。同时提前公布评价标准，让成员了解努力与结果之间的关系。",
      },
    ],
  };
  const generic = [
    { title: "第一章学习总结", description: "总结本章核心概念，并举出一个应用实例。", answer: "本章介绍了课程的基本概念。我通过整理概念之间的关系，并结合实例理解了它们的应用。" },
    { title: "课程拓展练习", description: "结合课程资料完成拓展分析。", answer: "我查阅了课程资料，比较了不同概念的适用条件，并整理了自己的分析过程。" },
  ];
  const tasks = prompts[cid] || generic;

  for (let hi = 0; hi < 3; hi++) {
    const hid = `hw_${cid}_${hi + 1}`;
    const task = tasks[hi % tasks.length];
    const draft = hi === 2;
    const qs = hi === 0 ? pick(1, 3) : hi === 1 ? pick(4, 2) : [];
    const due = hi === 0 ? days(-7) : hi === 1 ? days(3 + (cid.length % 3)) : days(10);
    const published = days(hi === 0 ? -14 : -3);
    insert("homework", {
      id: hid, course_id: cid, teacher_id: teacher,
      title: draft ? `${c.name}：阶段综合作业` : task.title,
      description: draft ? "综合运用本阶段所学知识，完成一份学习报告。" : task.description,
      status: draft ? "draft" : "published",
      due_at: due, max_score: 100, allow_late: hi === 0 ? 1 : 0,
      attachments_json: "[]", questions_json: J(qs),
      rubric: "概念准确 40 分；分析过程完整 40 分；表达清晰、结论有依据 20 分。",
      created_at: published, published_at: draft ? null : published,
    });
    for (const cls of classes) run("INSERT INTO homework_classes(homework_id,class_id) VALUES (?,?)", [hid, cls]);
    if (draft) continue;

    students.forEach((s, si) => {
      let status: string;
      if (hi === 0) {
        status = si === 4 ? "missing" : si === 8 ? "returned" : si === 6 ? "submitted" : "graded";
      } else {
        status = si === 0 ? "draft" : [1, 3, 5, 7].includes(si) ? "submitted" : si === 2 ? "graded" : "missing";
      }
      if (status === "missing") return;
      const answers = answerSet(qs, si, hi + 1, 0.05);
      const late = hi === 0 && si === 3 ? 1 : 0;
      const submitted = hi === 0 ? days(late ? -6.5 : -8 - (si % 3) * 0.3) : days(-1 - (si % 2) * 0.2);
      const score = Math.max(55, Math.min(98, Math.round(abilities[si % abilities.length] * 100 + ((hi + si) % 5) - 2 - late * 5)));
      const feedback =
        status === "graded"
          ? score >= 90 ? "分析完整，概念使用准确，例子与结论衔接清楚。" :
            score >= 75 ? "整体思路正确。建议补充关键步骤的解释，使结论更有依据。" :
            "已经完成主要内容，但部分概念和分析过程还需要进一步梳理。请结合课程资料复习。"
          : status === "returned" ? "请补充具体分析过程，并检查结论是否有足够依据。" : "";
      const subId = uid("sub");
      const gradedAt = status === "graded" ? days(hi === 0 ? -5 : -0.5) : null;
      const content = status === "draft" ? task.answer.slice(0, Math.ceil(task.answer.length / 2)) : task.answer;
      const h = get("SELECT * FROM homework WHERE id=?", [hid])!;
      const grading = initialGrading("homework", h, { content, answers_json: J(answers) });
      if (status === "graded") {
        grading.total_override = score;
        grading.feedback = feedback;
      } else if (status === "returned") grading.return_reason = feedback;
      insert("submissions", {
        id: subId, homework_id: hid, user_id: s.id,
        content,
        answers_json: J(answers), attachments_json: "[]", status,
        score: status === "graded" ? score : status === "submitted" ? finalScore("homework", h, grading) : null,
        feedback,
        late,
        submitted_at: status === "draft" ? null : submitted,
        graded_at: gradedAt,
        graded_by: status === "graded" ? teacher : null,
        updated_at: submitted,
        grading_json: ["draft", "returned"].includes(status) ? "{}" : J(grading),
        reviewed_at: gradedAt,
        reviewed_by: status === "graded" ? teacher : null,
        released_at: gradedAt,
      });
      if (status === "returned")
        run("UPDATE submissions SET grading_json=? WHERE id=?", [J(grading), subId]);
      if (status === "graded")
        applyWrong("homework", h, get("SELECT * FROM submissions WHERE id=?", [subId])!, grading);
    });
  }

  const kinds = [
    { kind: "pre", title: "学前诊断测评", day: -16, count: 5 },
    { kind: "post", title: "阶段学习测评", day: -4, count: 6 },
    { kind: "ability", title: "综合能力测评", day: -1, count: 6 },
  ];
  kinds.forEach((k, ki) => {
    const qs = pick(ki * 2, k.count);
    if (k.kind === "ability" && essays.length) qs.push({ ...essays[0] });
    if (!qs.length) return;
    const aid = `as_${cid}_${k.kind}`;
    insert("assessments", {
      id: aid, course_id: cid, title: `${c.name} · ${k.title}`, kind: k.kind,
      status: "published", created_by: teacher, questions_json: J(qs),
      config_json: J({ time_limit: k.kind === "ability" ? 40 : 20, max_attempts: 1, show_answers: true }),
      due_at: k.kind === "ability" ? days(5) : days(k.day + 3),
      created_at: days(k.day - 1),
    });
    for (const cls of classes) run("INSERT INTO assessment_classes(assessment_id,class_id) VALUES (?,?)", [aid, cls]);

    students.forEach((s, si) => {
      if (k.kind === "ability" && (si === 0 || si % 3 !== 1)) return;
      if (k.kind === "post" && si === 4) return;
      const answers = answerSet(qs, si, ki + 2, ki === 1 ? 0.1 : 0);
      const results = gradeAll(qs, answers);
      const pending = results.some((r) => r.correct === null);
      const submitted = days(k.day + (si % 3) * 0.15);
      const attemptId = uid("att");
      const a = get("SELECT * FROM assessments WHERE id=?", [aid])!;
      const grading = initialGrading("assessment", a, { answers_json: J(answers) });
      insert("attempts", {
        id: attemptId, assessment_id: aid, user_id: s.id,
        answers_json: J(answers), results_json: J(results),
        score: pending ? null : percent(results),
        status: pending ? "submitted" : "graded",
        started_at: new Date(Date.parse(submitted) - 15 * 60000).toISOString(),
        submitted_at: submitted,
        grading_json: J(grading),
        reviewed_at: pending ? null : submitted,
        reviewed_by: pending ? null : teacher,
        released_at: pending ? null : submitted,
      });
      if (!pending)
        applyWrong("assessment", a, get("SELECT * FROM attempts WHERE id=?", [attemptId])!, grading);
    });
  });

  students.forEach((s, si) => {
    const count = Math.min(files.length, Math.max(1, Math.round(files.length * abilities[si % abilities.length] * 0.65)));
    files.slice(0, count).forEach((f, fi) => {
      run(
        "INSERT OR IGNORE INTO reading(user_id,file_id,page,favorite,completed,updated_at) VALUES (?,?,?,?,?,?)",
        [s.id, f.id, fi === count - 1 ? 2 : 1, si === 0 && fi === 0 ? 1 : 0, fi < count - 1 ? 1 : 0, days(-1 - fi * 0.4 - si * 0.03)],
      );
    });
    insert("activity", {
      id: uid("ac"), user_id: s.id, course_id: cid, type: "read",
      detail: files.length ? `阅读了《${files[Math.min(count, files.length) - 1].title}》` : `开始学习${c.name}`,
      created_at: days(-1 - si * 0.1),
    });
  });

  insert("announcements", {
    id: uid("an"), course_id: cid, class_id: null, author_id: teacher,
    title: `${c.name}：本周学习提示`,
    content: `本周请继续学习${chapters[1]?.title || chapters[0]?.title || c.name}。完成阅读后，可以做一次自主练习，并回顾错题。${tasks[1].title}请在截止时间前提交。`,
    created_at: days(-2),
  });

  const did = uid("dis");
  insert("discussions", {
    id: did, course_id: cid, user_id: "u_student", parent_id: null,
    title: `${chapters[0]?.title || c.name}学习讨论`,
    content: `学习${c.name}时，怎样把课程中的基本概念应用到实际问题中？大家有没有推荐的整理方法？`,
    resolved: 0, created_at: days(-2),
  });
  insert("discussions", {
    id: uid("dis"), course_id: cid, user_id: teacher, parent_id: did,
    title: "", content: "可以先用自己的话解释概念，再找一个具体例子，最后比较不同方法的适用条件。欢迎大家分享自己的例子。",
    resolved: 0, created_at: days(-1.5),
  });
  insert("discussions", {
    id: uid("dis"), course_id: cid, user_id: "u_sim_1", parent_id: did,
    title: "", content: "我每周会把本章内容整理成几个问题，复习时先独立回答，再对照课件检查。",
    resolved: 0, created_at: days(-1),
  });

  const kps = all("SELECT * FROM knowledge_points WHERE course_id=? ORDER BY sort_order,rowid LIMIT 6", [cid]);
  const firstFile = files[0];
  insert("notes", {
    id: uid("note"), user_id: "u_student", course_id: cid, file_id: firstFile?.id || null,
    title: `${c.name} · 学习笔记`,
    content: `# ${c.name}\n\n## 重点回顾\n\n${kps.slice(0, 4).map((k) => `- **${k.title}**${k.description ? "：" + k.description : ""}`).join("\n")}\n\n## 待解决问题\n\n还需要结合练习检查自己是否理解了各概念的适用条件。`,
    created_at: days(-3), updated_at: days(-1),
  });
  for (const [i, k] of kps.slice(0, 4).entries()) {
    const chapter = k.chapter_id ? get("SELECT title FROM chapters WHERE id=?", [k.chapter_id])?.title : "";
    const related = files.find((f) => f.chapter === chapter) || firstFile;
    const snippet = related
      ? get("SELECT text FROM chunks WHERE file_id=? AND text LIKE ? ORDER BY seq LIMIT 1", [related.id, `%${k.title}%`])?.text
      : null;
    insert("flashcards", {
      id: uid("card"), user_id: "u_student", course_id: cid,
      deck: `${c.name}复习卡片`, front: `请解释：${k.title}`,
      back: k.description || (snippet ? String(snippet).slice(0, 500) : `请结合${chapter || c.name}的课程资料，说明${k.title}的含义及应用。`),
      level: i % 3, due_at: days(i % 2 === 0 ? -0.1 : 1), created_at: days(-3),
    });
  }
  insert("events", {
    id: uid("ev"), user_id: "u_student", course_id: cid,
    title: `复习${c.name}`, description: "回顾课程笔记，重新完成尚未掌握的错题。",
    start_at: days(1 + (cid === "prob" ? 1 : cid === "mgmt" ? 2 : 0)),
    done: 0, created_at: days(-1),
  });
  insert("events", {
    id: uid("ev"), user_id: teacher, course_id: cid,
    title: `${c.name}课程答疑`, description: "集中解答本周作业和测评中的常见问题。",
    start_at: days(2), done: 0, created_at: days(-1),
  });
  for (const s of students) {
    insert("notifications", {
      id: uid("nt"), user_id: s.id, title: "新作业已发布",
      content: `${c.name}：${tasks[1].title}`,
      link: `/?view=homework&id=hw_${cid}_2`, is_read: 0, created_at: days(-3),
    });
  }
}

export function initializationSummary() {
  return {
    users: get("SELECT COUNT(*) n FROM users")?.n || 0,
    courses: get("SELECT COUNT(*) n FROM courses")?.n || 0,
    files: get("SELECT COUNT(*) n FROM files")?.n || 0,
    questions: get("SELECT COUNT(*) n FROM questions")?.n || 0,
    chunks: get("SELECT COUNT(*) n FROM chunks")?.n || 0,
  };
}
