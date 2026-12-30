# 智学 Study Agent

面向高校学生和教师的学习工作智能体。学生和教师可以按传统方式使用课程、作业、测评和班级页面，也可以通过一个跨课程的全局智能助手完成同样的任务。两种入口共享同一份数据和权限规则。

技术栈：Next.js 16、React 19、TypeScript、SQLite、Model Context Protocol（MCP）。支持浏览器和桌面窗口运行。

详细内容见 [平台功能全览](docs/OVERVIEW.md) 和 [评测与压测报告](docs/BENCHMARKS.md)。

## 亮点

- **双入口，一份业务**：160 余个接口同时服务页面、智能助手和外部 MCP 客户端。
- **87 个工具按需装配**：意图感知路由让输入 token 减少 45%。152 项端到端任务中，基础集通过 97.6%；进阶集最近一次单次运行为 70/70。申诉任务最近 3 次复测通过 3 次。
- **面向课件的 RAG**：版面清洗、得分融合和多级重排，单标签测试集 MRR@10 从 0.682 提升到 0.735。接入交叉编码器后，分级测试集为 0.800，原 155 条测试集为 0.791。
- **并发优化**：混合压测 50 并发吞吐从 58.3 提升到 208.3 req/s，P95 从 1407 ms 降到 361 ms。
- **免安装运行**：`npm run package` 生成 40 MB 的便携应用。

以上数据来自本地私有课程数据和合成负载，条件与局限见评测报告。

## 功能

### 全局智能助手

- 入口位于顶部导航，所有对话覆盖用户可访问的全部课程。
- 每轮读取最新的作业、测评和公告。教师发布作业后，学生询问助手即可看到作业，并通过卡片直接进入作答页面。
- 流式展示思考过程、任务计划、工具调用、子智能体执行和最终回答。任务在服务端继续执行，页面重新打开后按会话续流；支持停止任务。
- 主智能体可将复杂任务委派给课程讲解、学习分析、出题与批改、资料研究四个专业子智能体。
- 生成练习缺少课程、题量或难度时，弹出表单收集参数。提交、发布、批改和删除等操作需要用户确认。
- 生成 Word 文档、思维导图、图表和记忆卡片；支持附件、图片、学习记忆和内置网页浏览器。

### 课程与教学

- **课程学习**：按课前、课中、课后组织，包括学前测评、课前预习、课程内容、作业、学后测评和能力测评。
- **资源库**：课程资料和个人文件按文件夹管理，支持全文搜索、在线预览和下载。
- **注册与审核**：学生注册时选择学习课程，由任课教师审核；教师注册时选择授课课程，由管理员审核。
- **班级**：教师创建班级并关联课程，学生通过邀请码加入，教师可审批成员。
- **作业**：教师向指定班级或课程学生发布作业，并设置是否自动批改；学生保存草稿、上传附件并提交。
- **批阅与成绩**：客观题支持自动批改，开放题可生成参考分和分析。教师复核后选择是否公布成绩，学生可对已公布成绩提出申诉。
- **题库与测评**：题库支持多条件筛选、搜索、排序、分页和批量管理；成绩公布后，错题进入错题本。
- **学习记录**：笔记、记忆卡片、学习计划、课程讨论、公告和班级学情分析。
- **平台管理**：管理员维护所有用户、课程和班级，审核教师，查看操作记录。

## 本地运行

需要 Node.js 24。PDF 文本提取和页面预览需要 Python 3 及 PyMuPDF。

```powershell
npm install
python -m pip install -r requirements.txt
Copy-Item .env.example .env
npm run seed
npm run dev -- -p 3000 -H 127.0.0.1
```

macOS 或 Linux 使用 `cp .env.example .env` 创建配置文件。

在 `.env` 中填写支持工具调用的 OpenAI 兼容模型。向量模型为可选项；未配置时使用 BM25 关键词检索。首次启动会自动初始化数据库。

打开 http://127.0.0.1:3000 ，使用以下演示账号：

| 角色 | 用户名 | 密码 |
| --- | --- | --- |
| 学生 | `student` | `student123` |
| 教师 | `teacher` | `teacher123` |
| 管理员 | `admin` | `admin123` |

这些账号仅用于本地演示。公开部署前请修改账号密码并设置 `AUTH_SECRET`。

桌面模式：

```powershell
npm run desktop
```

macOS / Linux 一键启动用 `sh start.sh`。生成免安装便携包、备份和迁移数据见 [便携运行与迁移](docs/PORTABILITY.md)：

```bash
npm run package
npm run doctor
npm run backup
```

生产模式：

```powershell
npm run build
npm run start
```

## 建议试用

1. 使用教师账号，在「教学任务」中向某个班级发布一份作业。
2. 切换到学生账号，打开顶部的「智能助手」，询问“我还有哪些作业没交？”
3. 点击回答中的作业卡片，完成并提交作业，再返回对话查看卡片状态。
4. 询问“请根据课程资料解释条件概率”，点击引用打开对应资料页面。
5. 发送“帮我生成一套练习题”，在弹窗中选择课程、题量和难度。

## 添加课程

教师可以在「课程中心」创建课程或点击「导入课程包」，然后把课程分配给班级。也可以直接在课程资源库上传资料，系统会提取文本并建立检索索引。

公开仓库包含 `data/demo/courses.json` 演示课程。需要使用自己的课程数据时，可参考 `src/lib/platform/sources.ts` 中的课程包结构。

## 测试

```powershell
npx tsc --noEmit
npm test
npm run eval
```

`tests/` 中的测试使用独立的临时数据库。`npm run eval` 需要先启动服务，并会调用已配置的模型执行 `eval/tasks.json` 中的任务；结果保存在 `eval/last-report.json`。

评测与压测在数据库副本上运行，不需要先启动服务：

```bash
npm run bench:rag:build   # 从课程资料生成检索评测集
npm run bench:rag         # 检索消融
npm run bench:rag:holdout # 生成多相关分级标注集
npm run bench:rerank      # 交叉编码器调参与验证，需重排服务
npm run bench:agent       # 真实模型端到端评测，--compare 对比工具路由，--suite=hard 进阶任务
npm run bench:agent-load  # 运行时并发与容错
npm run bench:runtime     # 工具输出、索引更新与调用治理
npm run bench:rpc         # 接口耗时
npm run build && npm run bench:bundle   # 首屏体积
npm run bench:load
```

## 文档

- [平台功能全览](docs/OVERVIEW.md)
- [评测与压测报告](docs/BENCHMARKS.md)
- [优化记录](docs/OPTIMIZATIONS.md)
- [便携运行与迁移](docs/PORTABILITY.md)
- [教学与管理业务流程](docs/WORKFLOWS.md)
- [架构说明](docs/ARCHITECTURE.md)
- [开发记录与问题处理](docs/WORKLOG.md)
- [智能体接口](docs/AGENT_API.md)
- [平台接口](docs/CONTRACT.md)
- [MCP 接入](mcp/README.md)
- [桌面应用](desktop/README.md)
- [分岗位亮点](docs/ROLE_HIGHLIGHTS.md)
- [项目复盘与简历说明](docs/RESUME_NOTES.md)

## 数据范围

仓库包含应用代码和可公开的演示数据。真实课程资料、原始题库、运行数据库、密钥和部署配置不在公开仓库中。演示班级、学生和学习记录均为模拟数据。
