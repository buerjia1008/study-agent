# 智学 MCP 服务

- `academic.mjs`：课程、资料、作业、测评、班级、学习记录。
- `smart-tools.mjs`：文档、思维导图、图表、记忆卡片、计算、总结和网络浏览。
- `management.mjs`：课程与班级创建、选课审核、个人资料、批阅与成绩公布、成绩申诉、题库维护和管理员用户管理。

三个服务都通过标准输入输出运行，并将请求转发到正在运行的智学服务。业务逻辑和权限检查统一由智学服务执行。

## 外部客户端连接

1. 启动智学，例如 `npm run dev`。
2. 在项目根目录运行 `node mcp/login.mjs`，登录后获得有效期为 7 天的个人令牌。
3. 在 MCP 客户端中配置以下服务，将路径和令牌替换为实际值：

```json
{
  "mcpServers": {
    "study-academic": {
      "command": "node",
      "args": ["C:/path/to/baixiao_agent/mcp/academic.mjs"],
      "env": {
        "STUDY_MCP_URL": "http://127.0.0.1:3000",
        "STUDY_MCP_TOKEN": "<个人令牌>"
      }
    },
    "study-smart-tools": {
      "command": "node",
      "args": ["C:/path/to/baixiao_agent/mcp/smart-tools.mjs"],
      "env": {
        "STUDY_MCP_URL": "http://127.0.0.1:3000",
        "STUDY_MCP_TOKEN": "<个人令牌>"
      }
    },
    "study-management": {
      "command": "node",
      "args": ["C:/path/to/baixiao_agent/mcp/management.mjs"],
      "env": {
        "STUDY_MCP_URL": "http://127.0.0.1:3000",
        "STUDY_MCP_TOKEN": "<个人令牌>"
      }
    }
  }
}
```

也支持 Streamable HTTP：

- `http://127.0.0.1:3000/api/mcp/academic`
- `http://127.0.0.1:3000/api/mcp/smart-tools`
- `http://127.0.0.1:3000/api/mcp/management`

请求头使用 `Authorization: Bearer <个人令牌>`。

提交、发布、批改和删除等操作需要客户端支持 MCP elicitation，由用户确认后执行。客户端不支持时，这些操作不会执行。

登录用户可以通过 `GET /api/mcp/tokens` 查看自己的令牌列表，通过 `DELETE /api/mcp/tokens?id=<id>` 撤销令牌。
