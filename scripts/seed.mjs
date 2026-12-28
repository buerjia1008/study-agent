import { DatabaseSync } from "node:sqlite";
import { randomBytes, scryptSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = path.resolve(root, process.env.DATABASE_PATH || "./data/study.db");
const schema = fs.readFileSync(path.join(root, "src/lib/schema.sql"), "utf8");

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function loadJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
}

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

fs.mkdirSync(path.dirname(dbPath), { recursive: true });
if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);

const db = new DatabaseSync(dbPath);
db.exec(schema);

const courses = [
  ["c-dav", "data-analysis", "数据分析与可视化", "李老师", "从数据清洗、图表选择到交互式分析的课程。"],
  ["c-mgmt", "management", "管理学原理", "廖老师", "计划、组织、领导、控制与小组决策。"],
  ["c-prob", "probability", "概率论与数理统计", "刘老师", "随机事件、条件概率与统计推断基础。"],
  ["c-cell", "cell-biology", "细胞生物学", "朱老师", "细胞结构、膜功能和遗传信息表达。"],
];

const insertCourse = db.prepare(
  "INSERT INTO courses (id, slug, name, instructor, summary) VALUES (?, ?, ?, ?, ?)",
);
for (const row of courses) insertCourse.run(...row);

const users = [
  ["u-teacher", "teacher", "teacher123", "李老师", "teacher", null, "信息学院"],
  ["u-s1", "student", "student123", "陈晓禾", "student", "2024001", "信息学院"],
  ["u-s2", "s2024002", "student123", "王予安", "student", "2024002", "信息学院"],
  ["u-s3", "s2024003", "student123", "赵清和", "student", "2024003", "信息学院"],
  ["u-s4", "s2024004", "student123", "刘沐白", "student", "2024004", "信息学院"],
  ["u-s5", "s2024005", "student123", "周南星", "student", "2024005", "信息学院"],
];
const insertUser = db.prepare(
  "INSERT INTO users (id, username, password_hash, real_name, role, student_no, department) VALUES (?, ?, ?, ?, ?, ?, ?)",
);
for (const [id, username, password, real, role, no, dept] of users) {
  insertUser.run(id, username, hashPassword(password), real, role, no, dept);
}

db.prepare("INSERT INTO classes (id, name, grade, major) VALUES (?, ?, ?, ?)").run(
  "cls-1",
  "计科2301",
  "2023",
  "计算机科学与技术",
);
db.prepare("INSERT INTO classes (id, name, grade, major) VALUES (?, ?, ?, ?)").run(
  "cls-2",
  "计科2302",
  "2023",
  "计算机科学与技术",
);

const classCourses = [
  ["cls-1", "c-dav", "u-teacher"],
  ["cls-1", "c-mgmt", "u-teacher"],
  ["cls-1", "c-prob", "u-teacher"],
  ["cls-2", "c-cell", "u-teacher"],
  ["cls-2", "c-dav", "u-teacher"],
];
const insertCC = db.prepare("INSERT INTO class_courses (class_id, course_id, teacher_id) VALUES (?, ?, ?)");
for (const row of classCourses) insertCC.run(...row);

const enroll = db.prepare("INSERT INTO enrollments (user_id, class_id, course_id) VALUES (?, ?, ?)");
for (const sid of ["u-s1", "u-s2", "u-s3"]) {
  enroll.run(sid, "cls-1", "c-dav");
  enroll.run(sid, "cls-1", "c-mgmt");
  enroll.run(sid, "cls-1", "c-prob");
}
for (const sid of ["u-s4", "u-s5"]) {
  enroll.run(sid, "cls-2", "c-cell");
  enroll.run(sid, "cls-2", "c-dav");
}

const courseIdByName = Object.fromEntries(courses.map((c) => [c[2], c[0]]));

const corpus = loadJson("data/demo/corpus.json");
const insertMat = db.prepare(
  "INSERT INTO materials (id, course_id, chapter, title, source, text) VALUES (?, ?, ?, ?, ?, ?)",
);
for (const item of corpus) {
  insertMat.run(item.id, courseIdByName[item.course], item.chapter, item.title, item.source, item.text);
}

const questions = loadJson("data/demo/questions.json");
const insertQ = db.prepare(
  "INSERT INTO questions (id, course_id, chapter, kp, type, difficulty, stem, options_json, answer, explanation, visibility) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
for (const q of questions) {
  insertQ.run(
    q.id,
    courseIdByName[q.course],
    q.chapter,
    q.kp,
    q.type,
    q.difficulty,
    q.stem,
    JSON.stringify(q.options),
    q.answer,
    q.explanation,
    "public",
  );
}

// Optional private overlay: local campus extracts stay on disk and are gitignored.
const privateExtracts = readJsonl(path.join(root, "data/raw/extracts.jsonl"));
let overlay = 0;
for (const [i, rec] of privateExtracts.entries()) {
  const courseName = Object.keys(courseIdByName).find((name) => (rec.folder_course || "").includes(name));
  if (!courseName) continue;
  const text = String(rec.content || "").trim();
  const fileName = String(rec.file_name || "");
  if (text.length < 80) continue;
  if (/试题|试卷|答案|考试|作业/.test(fileName)) continue;
  insertMat.run(
    `priv-${i}`,
    courseIdByName[courseName],
    "本地资料副本",
    rec.file_name || `资料 ${i + 1}`,
    "本地课程资料副本（不入库公开仓库）",
    text.slice(0, 4000),
  );
  overlay += 1;
}

const homework = [
  ["hw-1", "c-dav", "cls-1", "实验1：表格数据清洗", "2026-12-20", "完成缺失值处理和清洗说明。"],
  ["hw-2", "c-dav", "cls-1", "实验2：图表选择与解读", "2026-12-30", "针对给定数据选择图表并写出结论。"],
  ["hw-3", "c-mgmt", "cls-1", "案例分析：小组决策复盘", "2026-12-29", "用计划-组织-领导-控制复盘一次小组作业。"],
  ["hw-4", "c-prob", "cls-1", "习题：条件概率", "2026-12-18", "完成条件概率与独立性习题。"],
  ["hw-5", "c-dav", "cls-2", "实验1：表格数据清洗", "2026-12-30", "完成缺失值处理和清洗说明。"],
];
const insertHw = db.prepare(
  "INSERT INTO homework (id, course_id, class_id, title, due_at, description) VALUES (?, ?, ?, ?, ?, ?)",
);
for (const row of homework) insertHw.run(...row);

const sub = db.prepare(
  "INSERT INTO homework_submissions (homework_id, user_id, status, score, submitted_at) VALUES (?, ?, ?, ?, ?)",
);
const hwState = [
  ["hw-1", "u-s1", "submitted", 88, "2026-12-19"],
  ["hw-1", "u-s2", "submitted", 91, "2026-12-18"],
  ["hw-1", "u-s3", "missing", null, null],
  ["hw-2", "u-s1", "missing", null, null],
  ["hw-2", "u-s2", "submitted", 84, "2026-12-27"],
  ["hw-2", "u-s3", "missing", null, null],
  ["hw-3", "u-s1", "missing", null, null],
  ["hw-3", "u-s2", "missing", null, null],
  ["hw-3", "u-s3", "submitted", 79, "2026-12-26"],
  ["hw-4", "u-s1", "submitted", 76, "2026-12-17"],
  ["hw-4", "u-s2", "submitted", 82, "2026-12-17"],
  ["hw-4", "u-s3", "submitted", 70, "2026-12-18"],
  ["hw-5", "u-s4", "submitted", 90, "2026-12-21"],
  ["hw-5", "u-s5", "missing", null, null],
];
for (const row of hwState) sub.run(...row);

const quizzes = [
  ["qz-1", "c-dav", "cls-1", "第1-2章小测", "quiz", 100],
  ["qz-2", "c-dav", "cls-1", "期中测验", "midterm", 100],
  ["qz-3", "c-prob", "cls-1", "条件概率测验", "quiz", 100],
  ["qz-4", "c-mgmt", "cls-1", "管理职能小测", "quiz", 100],
];
const insertQz = db.prepare(
  "INSERT INTO quizzes (id, course_id, class_id, title, kind, max_score) VALUES (?, ?, ?, ?, ?, ?)",
);
for (const row of quizzes) insertQz.run(...row);

const score = db.prepare("INSERT INTO quiz_scores (quiz_id, user_id, score, status) VALUES (?, ?, ?, ?)");
const scores = [
  ["qz-1", "u-s1", 86, "graded"],
  ["qz-1", "u-s2", 92, "graded"],
  ["qz-1", "u-s3", 74, "graded"],
  ["qz-2", "u-s1", 81, "graded"],
  ["qz-2", "u-s2", 88, "graded"],
  ["qz-2", "u-s3", null, "pending"],
  ["qz-3", "u-s1", 79, "graded"],
  ["qz-3", "u-s2", 85, "graded"],
  ["qz-3", "u-s3", 68, "graded"],
  ["qz-4", "u-s1", 90, "graded"],
  ["qz-4", "u-s2", 77, "graded"],
  ["qz-4", "u-s3", 83, "graded"],
];
for (const row of scores) score.run(...row);

const preQuestions = questions.filter((q) => q.course === "数据分析与可视化").slice(0, 4);
db.prepare(
  "INSERT INTO assessments (id, course_id, class_id, title, kind, status, created_by, config_json, questions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
).run(
  "as-pre-dav",
  "c-dav",
  "cls-1",
  "数据分析与可视化 · 学前测评",
  "pre",
  "published",
  "u-teacher",
  JSON.stringify({ questionCount: 4 }),
  JSON.stringify(preQuestions),
  "2026-12-01T08:00:00Z",
);

console.log(`seeded ${dbPath}`);
console.log(`demo materials: ${corpus.length}, private overlay: ${overlay}, questions: ${questions.length}`);
