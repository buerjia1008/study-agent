# Study Agent 模块接口约定

新产品中文名：**智学**，英文名 **Study Agent**。界面全部使用简体中文。

## 基础模块

- `src/lib/core/db.ts`：`all`, `get`, `run`, `insert`, `update`, `tx`, `uid`, `now`, `parse`, `fail`, `required`, `AppError`, `dataDir`, `storageDir`, `Row`。数据库为 `data/platform.db`。
- `src/lib/core/access.ts`：`User`, `COOKIE`, 密码与会话函数、`requireUser(req)`、课程和班级权限、`notify`、`logActivity`。
- `src/lib/core/llm.ts`：`complete`, `completeJSON`, `streamChat`, `embed`, `llmAvailable`, `embeddingsAvailable`。

## 平台后端（由平台模块实现）

### 初始化

`src/lib/platform/init.ts` 导出 `ensureInit(): void`。数据库为空时自动初始化。所有 API 入口先调用它。

### 统一 RPC

`POST /api/rpc`，请求体 `{ "action": "...", ...params }`，成功时直接返回数据 JSON，失败返回 `{ "error": "中文错误" }` 和非 2xx。

`src/lib/platform/rpc.ts` 导出：

```ts
export async function dispatch(user: User, action: string, params?: Record<string, any>): Promise<any>
```

智能体工具复用 `dispatch`，保证网页和智能体权限一致。

### 文件

- `POST /api/files`：multipart，字段 `file`（可多个）、`course_id`、`kind`（`course` | `personal` | `attachment`）、`folder`、`chapter`。返回 `{ files: FileMeta[] }`。
- `GET /api/files/:id`：内联返回原文件；`?download=1` 下载原文件。
- `GET /api/files/:id?format=pdf`：返回可预览的 PDF（Office 文件转换后的 PDF）。
- `GET /api/files/:id?format=page&page=1`：返回该页 JPEG 图片。
- `GET /api/files/:id?format=html`：返回清理后的 HTML 预览（docx 等）。
- `GET /api/files/:id?format=docx`：将笔记、Markdown 等导出为 Word（支持生成文件和笔记）。

`FileMeta`：files 表字段，去掉 `path` 和 `units_json`，附加 `course_name`, `favorite`, `completed`, `last_page`。

`src/lib/platform/files.ts` 导出：

```ts
export type Unit = { loc: string; text: string };
export function fileAccess(user: User, id: string): Row;
export function fileMeta(user: User, row: Row): Row;
export function absolutePath(row: Row): string; // files.path 相对于 dataDir()
export async function saveFile(user: User, input: {
  buffer: Buffer; fileName: string; title?: string; courseId?: string | null;
  kind?: "course" | "personal" | "attachment" | "artifact";
  folder?: string; chapter?: string; units?: Unit[];
}): Promise<Row>; // 返回 FileMeta
export function readUnits(row: Row): Unit[];
export async function renderPage(user: User, id: string, page: number): Promise<Buffer>;
```

### 检索

`src/lib/platform/rag.ts`：

```ts
export type SearchHit = {
  chunk_id: string; file_id: string; course_id: string | null; course_name: string;
  title: string; loc: string; page: number; text: string; score: number;
  methods: string[];
};
export async function searchKnowledge(user: User, opts: {
  query: string; courseId?: string | null; fileIds?: string[]; limit?: number; signal?: AbortSignal;
}): Promise<{ hits: SearchHit[]; mode: string; warnings: string[] }>;
export function indexFile(fileId: string, units: Unit[]): void;
export function scheduleEmbedding(): void;
```

### 数据结构

题目 `Question`：
```ts
{ id: string; type: "single"|"multi"|"judge"|"fill"|"essay"; stem: string;
  options: Record<string,string>; answer: string; explanation: string;
  chapter: string; kp: string; difficulty: number; points?: number }
```
多选答案统一为 `"A,B"`；判断题答案为 `"正确"` 或 `"错误"`，options 为 `{}` 或 `{ "正确": "正确", "错误": "错误" }`。学生提交的答案统一为字符串。

学生未提交的测评和作业中，题目必须移除 `answer` 和 `explanation`。

### RPC actions

以下列出主要参数和返回值。`course_id` 可选的列表接口：不传表示全部可访问课程。

**会话**
- `session.me` → `{ user, courses, classes, unread }`
- `session.profile` `{real_name?, department?}`
- `session.password` `{old_password,new_password}`

**首页**
- `dashboard.get` → `{ courses: CourseCard[], homework: HomeworkItem[], assessments: AssessmentItem[], announcements: [], recent_files: FileMeta[], events: [], stats: {...}, activity: [], wrong_count }`
  - CourseCard = course + `teacher_name`, `chapter_count`, `file_count`, `question_count`, `progress` (0-100), `classes: [{id,name}]`, `student_count`

**课程**
- `courses.list` → `CourseCard[]`
- `courses.get` `{course_id}` → `{ course: CourseCard, chapters: [{id,title,sort_order,knowledge_points:[],files:FileMeta[]}], classes:[], announcements:[], recent_files:[] }`
- `courses.create` `{name,description?,code?,textbook?,credits?,color?,class_ids?}` → course
- `courses.update` `{course_id,...}`
- `courses.archive` `{course_id}`
- `courses.assign` `{course_id,class_ids}`
- `courses.packs` → `[{id,name,description,file_count,question_count,imported}]` 可导入课程包
- `courses.import` `{pack_id,class_ids?}` → course
- `courses.export` `{course_id}` → 教师导出课程包 JSON（含章节、知识点、题目、资料文本）
- `courses.importData` `{data,class_ids?}` → 导入课程包 JSON
- `chapters.save` `{course_id,id?,title,sort_order?}`
- `chapters.delete` `{id}`
- `knowledge.save` `{course_id,id?,chapter_id?,title,description?}`
- `knowledge.delete` `{id}`
- `knowledge.graph` `{course_id}` → `{nodes:[{id,label,type:"course"|"chapter"|"knowledge",mastery?:number}],edges:[{source,target}]}`

**班级**
- `classes.list` → `[{...class, student_count, pending_count, courses:[{id,name,teacher_name}], owner_name}]`（学生端不返回其他信息限制；邀请码仅教师可见）
- `classes.get` `{class_id}` → `{ class, students:[{id,username,real_name,student_no,status,homework_submitted,homework_total,avg_score,...}], courses:[], homework:[], assessments:[] }`
  - 学生只能看到班级基本信息和自己的数据。
- `classes.create` `{name,grade?,major?,term?,description?,require_approval?,course_ids?}`
- `classes.update` `{class_id,...}`
- `classes.delete` `{class_id}`
- `classes.join` `{invite_code}` → `{status,class}`
- `classes.leave` `{class_id}`
- `classes.addStudents` `{class_id,students:[{username,real_name?,student_no?}]}` → 已有学生加入；不存在则创建学生账号，初始密码 `student123`，返回创建结果
- `classes.removeStudent` `{class_id,user_id}`
- `classes.approve` `{class_id,user_id,approve:boolean}`
- `classes.regenerateCode` `{class_id}`
- `classes.student` `{class_id,user_id}` → 教师查看单个学生学习情况

**资料**
- `files.list` `{course_id?,query?,folder?,kind?,favorite?,chapter?}` → `FileMeta[]`
- `files.get` `{id}` → `{file:FileMeta, units:Unit[], preview:{type:"pages"|"html"|"image"|"text"|"audio"|"video", page_count:number}, notes:[]}`
- `files.update` `{id,title?,folder?,chapter?}`
- `files.delete` `{id}`
- `files.progress` `{id,page?,favorite?:boolean,completed?:boolean}`
- `search.query` `{query,course_id?,limit?}` → `{hits:SearchHit[],mode,warnings}`

**作业**
- `homework.list` `{course_id?,class_id?,status?}` → `HomeworkItem[]`
  - HomeworkItem = homework 字段（不含 questions）+ `course_name`, `classes:[{id,name}]`, `attachments:FileMeta[]`, `question_count`, `submission`（学生自己的提交或 null）, `stats`（教师：`{total,submitted,graded,missing}`）
- `homework.get` `{id}` → `{homework:HomeworkItem, questions:Question[], submission:Submission|null, submissions?:Submission[]}`
  - Submission = submissions 行 + `answers`, `attachments:FileMeta[]`, `real_name`, `student_no`, `class_name`
- `homework.save` `{id?,course_id,title,description,due_at?,max_score?,allow_late?,class_ids:[],attachment_ids:[],questions?:Question[],question_ids?:[],rubric?,publish?:boolean}` → homework
- `homework.publish` `{id,class_ids?}`
- `homework.close` `{id}`
- `homework.delete` `{id}`
- `homework.submit` `{id,content?,answers?:Record<string,string>,attachment_ids?:[],draft?:boolean}` → Submission
- `homework.grade` `{submission_id,score,feedback?,return?:boolean}`
- `homework.aiGrade` `{submission_id}` → `{score,feedback}`（仅建议，不直接发布成绩）
- `homework.remind` `{id}` → 提醒未提交学生

**题库**
- `questions.list` `{course_id?,query?,chapter?,type?,difficulty?,page?,page_size?}` → `{items:Question[],total,page,page_size}`
  - 学生只能检索已公开题目；学生列表中保留答案仅用于自主练习？——统一：学生题库列表不返回答案，通过练习测评作答。
- `questions.save` `{course_id,...Question}`
- `questions.delete` `{id}`
- `questions.generate` `{course_id,chapter?,topic?,count,types?:[],difficulty?,save?:boolean}` → `{items:Question[]}` AI 生成题目

**测评**
- `assessments.list` `{course_id?,kind?}` → `AssessmentItem[]`
  - AssessmentItem = assessments 字段（不含 questions_json）+ `course_name`, `question_count`, `classes`, `config`, `attempt`（学生最近一次）, `stats`（教师）
  - kind: `pre` 学前测评, `post` 学后测评, `ability` 能力测评, `practice` 自主练习
- `assessments.get` `{id,attempt_id?}` → `{assessment:AssessmentItem, questions:Question[], attempt:Attempt|null, attempts?:Attempt[]}`
  - Attempt = attempts 行 + `answers`, `results:[{question_id,correct:boolean|null,score,max_score,feedback,user_answer}]`, `real_name`
- `assessments.generate` `{course_id,kind,title?,chapter?,topic?,count,types?:[],difficulty?,source?:"bank"|"ai"|"mixed"|"wrong",time_limit?,class_ids?}` → 创建测评并返回 `{id}`。学生只能创建 practice，创建后立即可答；教师创建为草稿。
- `assessments.save` `{id?,course_id,kind,title,questions:Question[],config?,due_at?,class_ids?}` → `{id}`
- `assessments.publish` `{id,class_ids:[],due_at?}`
- `assessments.close` `{id}`
- `assessments.delete` `{id}`
- `assessments.start` `{id}` → Attempt
- `assessments.draft` `{id,attempt_id,answers}`
- `assessments.submit` `{id,attempt_id?,answers:Record<string,string>}` → Attempt
- `assessments.grade` `{attempt_id,scores:Record<string,number>,feedback?:string}`

**学情与错题**
- `analytics.get` `{course_id?,class_id?}` → `{ summary:{...}, courses:[], chapters:[{course_id,course_name,chapter,mastery,total,correct}], knowledge:[{course_id,kp,mastery,total}], trend:[{date,title,score,kind,course_name}], students?:[], weak:[] }`
- `wrong.list` `{course_id?,mastered?}` → `[{id,course_id,course_name,question:Question,user_answer,wrong_count,mastered,updated_at}]`
- `wrong.update` `{id,mastered:boolean}`
- `wrong.delete` `{id}`

**笔记、卡片、计划**
- `notes.list` `{course_id?,query?}` → notes[]（含 course_name）
- `notes.save` `{id?,course_id?,file_id?,title,content}` → note
- `notes.delete` `{id}`
- `notes.export` `{id}` → FileMeta（生成 Word 文件）
- `cards.list` `{course_id?}` → flashcards[]
- `cards.save` `{course_id?,deck?,cards:[{front,back}]}`
- `cards.review` `{id,remembered:boolean}`
- `cards.delete` `{id}`
- `events.list` → events[]
- `events.save` `{id?,course_id?,title,description?,start_at,done?}`
- `events.delete` `{id}`

**通知、公告、讨论**
- `notifications.list` → notifications[]
- `notifications.read` `{id?}`（不传 id 全部已读）
- `announcements.list` `{course_id?}` → `[{...announcement,author_name,course_name,class_name}]`
- `announcements.save` `{course_id?,class_id?,title,content}`
- `announcements.delete` `{id}`
- `discussions.list` `{course_id?,query?}` → `[{...discussion,author_name,author_role,course_name,replies:[...]}]`
- `discussions.save` `{course_id,parent_id?,title?,content}`
- `discussions.resolve` `{id}`
- `discussions.delete` `{id}`

**管理员**
- `admin.users` → users[]（不含密码）
- `admin.createUser` `{username,real_name,role,password,student_no?,department?}`

## 认证

- `POST /api/auth/login` `{username,password}` → `{user}`
- `POST /api/auth/logout`
- `POST /api/auth/register` `{username,password,real_name,student_no?,invite_code?}` → 注册学生并登录

## 前端路由

使用单页工作台：`/`，通过查询参数切换视图。
- `/?view=dashboard`
- `/?view=courses`
- `/?view=course&id=<course_id>`
- `/?view=library&course=<course_id>`
- `/?view=library&file=<file_id>&page=<n>`
- `/?view=homework&id=<homework_id>`
- `/?view=assessment&kind=pre|post|ability|practice&id=<assessment_id>`
- `/?view=questions`
- `/?view=classes&id=<class_id>`
- `/?view=analytics`
- `/?view=wrong`
- `/?view=notes`
- `/?view=calendar`
- `/?view=discussions`
- `/?view=announcements`
- `/?view=agent&conversation=<id>`
- `/?view=browser&url=<encoded>`
- `/?view=tools`
- `/?view=settings`

后端生成的通知链接使用上述格式。

## 智能体

由智能体模块实现，并补充以下接口说明到 `docs/AGENT_API.md`。
