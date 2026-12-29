# 智能体与浏览器接口

## 会话

- `GET /api/agent/conversations` → `{ conversations: [{id,title,course_id,created_at,updated_at}] }`
- `GET /api/agent/conversations?id=<id>` → `{ conversation, messages: [{id,role,content,events:AgentEvent[],attachments:FileMeta[],created_at}], running:boolean }`
- `DELETE /api/agent/conversations?id=<id>`
- `PATCH /api/agent/conversations` `{id,title}`

## 发送消息

`POST /api/agent/chat`

```ts
{
 conversation_id?: string;
 message: string;
 course_id?: string | null; // 兼容旧客户端；所有会话均为跨课程的全局会话，此字段会被忽略
 attachment_ids?: string[];
 context?: { file_id?: string; page?: number; selection?: string; web_page_id?: string };
 mode?: "auto" | "tutor" | "research" | "practice";
}
```

响应为 `application/x-ndjson`，每行一个 `AgentEvent`。

```ts
type AgentEvent = {
 id: string;              // 同一 id 的事件覆盖更新
 type: "start" | "reasoning" | "text" | "tool" | "plan" | "agent" |
       "citation" | "artifact" | "browser" | "form" | "approval" |
       "status" | "error" | "done";
 delta?: string;          // reasoning/text 增量；持久化后的事件使用 content
 content?: string;
 status?: "running" | "done" | "error" | "waiting" | "cancelled";
 title?: string;
 parent_id?: string;      // 子智能体事件所属的 agent 事件 id
 data?: any;
 time?: number;
};
```

- `start`: `data: {conversation_id, message_id, user_message_id}`
- `reasoning`: 模型返回的思考过程。
- `text`: 回答文本。若某轮文本之后又调用工具，该轮文本会保留为中间说明；`data.intermediate=true` 表示中间说明。
- `tool`: `title` 为中文工具名；`data:{name,server,args,result?,summary?,duration_ms?,fallback?:boolean}`
- `plan`: `data:{steps:[{title,status:"pending"|"running"|"done"}]}`
- `agent`: 子智能体，`title` 为子智能体名称，`content` 为任务或结果。
- `citation`: `data:{citations:[{index,chunk_id,file_id?,title,loc,page?,text,url?,course_name?}]}`。正文引用格式 `[1]`。
- `artifact`: `data:{kind:"file"|"homework"|"assessment"|"note"|"mindmap"|"cards"|"chart", id?,title,link?,content?,file?:FileMeta}`
- `cards`: 可操作的学习任务卡片。`data:{cards:ActionCard[],total,lists:[{label,link}]}`，每轮最多 8 张。
- `suggestions`: 回答后的继续提问建议。`data:{suggestions:string[]}`。
- `browser`: `data:{page_id,url,title}`，前端自动在右侧打开内置浏览器。
- `form`: 需要用户补充信息的弹窗。`data:{form_id,title,description?,fields:[{name,label,type:"select"|"multiselect"|"number"|"text"|"date",options?:[{label,value}],required?:boolean,default?:any}]}`
- `approval`: 需要用户确认的操作。`data:{approval_id,title,description,details?:any}`
- `status`: 一般状态或降级提示，`content`。
- `error`: `content` 错误信息。
- `done`: `data:{conversation_id,message_id,usage}`。`usage` 记录 `model_calls`、`prompt_tokens`、`completion_tokens`、`cached_tokens`、`tools_available`、`tools_exposed` 和 `tool_expansions`；`aux_calls`、`aux_prompt_tokens`、`aux_completion_tokens` 单独统计出题、参数抽取等工具内部的模型调用。

前端合并规则：按 `id` 保存；若新事件有 `delta`，追加到已有 `content`；其他字段覆盖。持久化事件只含完整 `content`。

## 交互与停止

- `POST /api/agent/respond` `{id, values?: Record<string,any>, approved?: boolean, cancelled?: boolean}`：回应 form 或 approval，原数据流继续。
- `POST /api/agent/stop` `{conversation_id}`
- `GET /api/agent/tools` → `{servers:[{name,description,status,tools:[{name,title,description}]}]}`
- `GET /api/agent/memory` → `{memories:[]}`
- `POST /api/agent/memory` `{content}`
- `DELETE /api/agent/memory?id=<id>`

## 内置浏览器

- `POST /api/browser` `{action:"open",url}` → `WebPage`
- `POST /api/browser` `{action:"search",query}` → `{results:[{title,url,snippet}]}`
- `GET /api/browser?id=<page_id>` → `WebPage`
- `GET /api/browser` → `{history:[{id,url,title,created_at}]}`

```ts
type WebPage = {
 id: string; url: string; title: string; content: string;
 links: {title:string;url:string}[];
 screenshot?: string; // 可选 data URL 或图片 URL
 created_at: string;
};
```

- `GET /api/browser/frame?id=<page_id>`：返回可在 sandbox iframe 中显示的网页代理内容。

## 补充说明

- 客户端断开连接后，任务仍会在服务端继续执行并保存。`GET /api/agent/chat?conversation_id=<id>` 可重新连接正在运行的任务，先返回当前已保存的完整事件，再继续发送增量事件。
- 同一会话同时只能运行一个任务；重复发送返回 409。
- 表单和确认请求的回应 `id` 分别为 `data.form_id` 和 `data.approval_id`。回应后，原事件会更新为 `done` 或 `cancelled`，并在 `data` 中记录 `resolved: true`。表单数字字段可包含 `min`、`max`。
- 生成练习时，未指定的必要参数（包括课程）通过表单收集。
- `GET /api/agent/cards` → 当前用户跨课程的待办任务和最近公告。
- `POST /api/agent/cards` `{cards:[{kind,id,page?}]}` → `{cards:ActionCard[]}`，按当前用户权限返回卡片的最新状态。
- `POST /api/agent/memory` 返回 `{memory}`；`PATCH /api/agent/conversations` 返回 `{conversation}`。
- MCP 服务状态为 `connected` 或 `fallback`。
- 思维导图产物额外包含 `root`、`svg`、`image`；图表产物额外包含 `chart: {type,labels,series,unit}`、`svg`、`image`；卡片产物额外包含 `cards`。`content` 同时提供可读的文本内容。
- `DELETE /api/browser?id=<page_id>` 删除一条浏览记录；不传 `id` 清空当前用户的浏览记录。
- 外部 MCP 客户端连接方式见 `mcp/README.md`。桌面应用启动方式见 `desktop/README.md`。
- 每个用户最多同时运行 4 个任务；全局上限由 `AGENT_MAX_RUNS`（默认 100）控制，超过时返回 429。
- `GET /api/health` → `{ok, uptime_s, llm, retrieval, active_runs}`，无需登录；数据库不可用时返回 503。
