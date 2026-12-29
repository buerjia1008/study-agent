// Intent-aware tool routing. The platform exposes 80+ tools; sending every schema on each
// model step costs tokens and attention. The router exposes a core set plus the domain
// groups implied by the conversation, and keeps the rest reachable through `load_tools`.
import { tokenize } from "@/lib/platform/util";

type Group = { key: string; label: string; pattern: RegExp; tools: string[] };

export const CORE_TOOLS = [
  "list_courses", "get_course", "get_dashboard", "search_knowledge", "list_files", "read_file",
  "list_homework", "get_homework", "summarize_document",
];

export const TOOL_GROUPS: Group[] = [
  { key: "assessment", label: "测评、练习与题库", pattern: /测评|测验|测试|考试|考了|考得|练习|习题|刷题|出.{0,6}题|做题|题目|题库|真题|组卷|试卷|模拟|quiz|exam|test|practice/i,
    tools: ["list_assessments", "get_assessment", "generate_assessment", "search_questions", "load_skill"] },
  { key: "analysis", label: "学情、错题与知识图谱", pattern: /学情|分析|错题|做错|答错|薄弱|掌握|弱点|短板|知识图谱|图谱|复习|学习计划|学习建议|成绩|分数|进步|趋势|怎么样|表现|问题出在/,
    tools: ["get_analytics", "list_wrong_questions", "get_knowledge_graph", "list_assessments", "get_assessment", "list_grades"] },
  { key: "todo", label: "待办与日程", pattern: /待办|任务|安排|今天|明天|后天|本周|这周|下周|最近|有什么事|要做|截止|ddl|deadline|计划|日程|日历/i,
    tools: ["list_assessments", "list_calendar", "list_announcements", "list_notifications"] },
  { key: "grades", label: "成绩与申诉", pattern: /成绩|分数|得分|多少分|考了|批阅|批改|申诉|复核|复查|公布|评分|改分|判错|判分/,
    tools: ["list_grades", "get_grading_detail", "list_grade_appeals", "submit_grade_appeal", "list_assessments", "load_skill"] },
  { key: "notes", label: "笔记与个人记录", pattern: /笔记|记录|记一下|记下来|保存|整理|删除|删掉|去掉/,
    tools: ["list_notes", "save_note", "delete_personal_item"] },
  { key: "cards", label: "记忆卡片与错题状态", pattern: /卡片|闪卡|背诵|背|记忆卡|抽认|已掌握|掌握了|记住了|flash\s*card/i,
    tools: ["list_flashcards", "create_flashcards", "generate_flashcards", "review_flashcard", "update_wrong_question", "list_wrong_questions", "delete_personal_item"] },
  { key: "calendar", label: "日程管理", pattern: /日程|日历|提醒我|安排.{0,8}(时间|明天|周|点)|学习计划|复习计划|规划|几点|\d\s*点|明天|后天|周[一二三四五六日天]|星期/,
    tools: ["list_calendar", "save_calendar_event", "delete_personal_item"] },
  { key: "memory", label: "长期记忆与个人资料", pattern: /记住|记得|以后|今后|偏好|习惯|喜欢|忘掉|忘记|记忆|个人资料|邮箱|电话|手机|我的资料|我的信息/,
    tools: ["manage_memory", "get_my_profile"] },
  { key: "community", label: "公告、通知与讨论", pattern: /公告|通知|消息|讨论|帖|提问|回复|发帖|论坛|交流/,
    tools: ["list_announcements", "publish_announcement", "list_notifications", "list_discussions", "post_discussion"] },
  { key: "class", label: "班级", pattern: /班|同学|学生|成员|邀请码|名单|人数/,
    tools: ["list_classes", "get_class", "join_or_leave_class"] },
  { key: "enrollment", label: "选课与申请", pattern: /选课|退课|退选|选修|申请|报课|报名|开课|可开|可选|还有.{0,6}课|课程目录|加入|退出|取消|审核|授课|想学|想教/,
    tools: ["browse_course_catalog", "list_my_enrollments", "apply_for_courses", "cancel_or_withdraw_course", "list_course_applications", "review_course_applications", "join_or_leave_class", "load_skill"] },
  { key: "generate", label: "文档、导图与图表生成", pattern: /文档|word|docx|markdown|导出|下载|报告|提纲|大纲|教案|模板|讲义|讲稿|计划|方案|总结|思维导图|脑图|导图|框架图|图|可视化|生成|画|制作|输出|写一/i,
    tools: ["generate_document", "generate_mindmap", "generate_chart"] },
  { key: "compute", label: "计算与统计", pattern: /计算|算一|算算|算出|求|等于|均值|平均|方差|标准差|中位|相关|换算|统计|概率|[\d)]\s*[-+*/×÷^]\s*[\d(]|sqrt|\d+%/i,
    tools: ["calculate", "generate_chart"] },
  { key: "web", label: "联网搜索与网页", pattern: /https?:|www\.|\.com|\.cn|\.org|\.edu|网|搜索|搜一下|查查|调研|研究|最新|新闻|前沿|链接|浏览器|外部|拓展|论文|业界|实际应用/i,
    tools: ["web_search", "open_web_page"] },
  { key: "homework_write", label: "作业提交与布置", pattern: /作业|草稿|提交|交上|上交|布置|催交|提醒/,
    tools: ["save_homework_draft", "submit_homework", "save_teacher_homework", "publish_homework", "remind_homework", "manage_teaching_task", "list_classes", "search_questions"] },
  { key: "grading", label: "批改与成绩发布", pattern: /批|阅|评分|打分|给.{0,10}分|复核|复审|公布|发布成绩|撤回|退回|重改|重批|更正|标准答案|申诉|改卷|判/,
    tools: ["list_grades", "get_grading_detail", "suggest_homework_grade", "suggest_assessment_grade", "grade_homework", "grade_assessment",
      "review_submission", "batch_grade_submissions", "correct_task_answer", "return_submission", "list_grade_appeals", "resolve_grade_appeal", "list_assessments", "get_assessment", "load_skill"] },
  { key: "task_admin", label: "测评发布与任务管理", pattern: /发布|延期|延长|推迟|截止|关闭|开放|复制|出一套|组卷|创建.{0,8}(测评|考试|测验)/,
    tools: ["list_assessments", "get_assessment", "generate_assessment", "publish_assessment", "manage_teaching_task", "publish_homework", "save_teacher_homework", "list_classes"] },
  { key: "bank_admin", label: "题库维护", pattern: /题库|录入|加.{0,4}题|添加.{0,6}题|新增.{0,6}题|修改.{0,8}题|题目.{0,6}(难度|公开|隐藏)|难度/,
    tools: ["search_questions", "save_bank_question", "batch_manage_questions"] },
  { key: "course_admin", label: "课程与班级建设", pattern: /(创建|新建|开设|建|开|新增|添加|修改|编辑|更新|归档|恢复|调整|设置).{0,12}(课|班|章节|知识点|学分|教材)|(课程|班级|章节).{0,8}(改|设置|归档|恢复)/,
    tools: ["create_course", "update_course", "archive_course", "save_course_chapter", "create_class", "update_class", "archive_class", "list_classes", "get_class", "load_skill"] },
  { key: "member_admin", label: "成员管理", pattern: /成员|移出|移除|踢|调班|转班|换班|分班|分配|加到|加入|拉进|邀请码|入班|名单|哪些学生|学生/,
    tools: ["manage_class_members", "list_course_members", "manage_course_members", "list_classes", "get_class", "list_course_applications", "review_course_applications"] },
  { key: "platform_admin", label: "平台管理", pattern: /用户|账号|帐号|账户|角色|管理员|停用|禁用|启用|封|日志|操作记录|审计|教师|老师|负责人/,
    tools: ["admin_search_users", "admin_create_user", "admin_manage_user", "admin_set_membership", "admin_assign_course_teachers", "admin_audit_logs", "load_skill"] },
];

const known = new Set([...CORE_TOOLS, ...TOOL_GROUPS.flatMap((g) => g.tools)]);

export type RoutableTool = { name: string; title?: string; description?: string };

export const routingEnabled = () => !["0", "off", "false"].includes(String(process.env.AGENT_TOOL_ROUTING || "").toLowerCase());

export function routeTools(tools: RoutableTool[], text: string, opts: { web?: boolean; prior?: string[] } = {}): Set<string> {
  const chosen = new Set(CORE_TOOLS);
  for (const g of TOOL_GROUPS) if (g.pattern.test(text)) g.tools.forEach((t) => chosen.add(t));
  if (opts.web) { chosen.add("web_search"); chosen.add("open_web_page"); }
  for (const t of opts.prior || []) chosen.add(t);
  // Lexical back-off for phrasings the intent patterns miss.
  const q = new Set(tokenize(text.slice(0, 600)));
  tools
    .filter((t) => !chosen.has(t.name))
    .map((t) => ({ name: t.name, s: [...new Set(tokenize(t.title || ""))].filter((w) => q.has(w) && !/(查看|课程|学生)/.test(w)).length }))
    .filter((t) => t.s >= 2)
    .sort((a, b) => b.s - a.s)
    .slice(0, 3)
    .forEach((t) => chosen.add(t.name));
  // Tools added later without a group stay visible.
  return new Set(tools.filter((t) => chosen.has(t.name) || !known.has(t.name)).map((t) => t.name));
}

/** Skills bundled with a group should not keep an empty group alive. */
export function hiddenGroups(tools: RoutableTool[], active: Set<string>) {
  const names = new Set(tools.map((t) => t.name));
  return TOOL_GROUPS.map((g) => ({ ...g, tools: g.tools.filter((t) => names.has(t) && !active.has(t)) }))
    .filter((g) => g.tools.some((t) => t !== "load_skill"));
}
