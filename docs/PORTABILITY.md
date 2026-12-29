# 便携运行与迁移

整个平台是一个 Node.js 进程加一个数据目录。数据库用 Node 内置的 `node:sqlite`，文件路径以相对数据目录的形式保存，所以拷走目录就能迁移。

## 三种运行方式

| 方式 | 目标机器需要 | 启动 |
| --- | --- | --- |
| 源码运行 | Node.js 24 | `npm install && npm run dev` |
| 一键桌面版 | Node.js 24 | Windows 双击 `desktop/start-windows.bat`；macOS / Linux 运行 `sh start.sh` |
| 便携版 | 无需安装 Node.js | 双击 `Start.bat` 或运行 `./start.sh` |

## 便携版

```bash
npm run package                 # 输出到 release/study-agent-<系统>-<架构>/
npm run package -- --no-runtime # 不附带 Node.js 运行时
```

打包过程：

1. 只把 Git 可见的源码复制到临时目录构建，`.env` 和私有数据不会进入产物，构建时也会剔除模型密钥等环境变量。
2. 使用 Next.js standalone 输出，只保留运行需要的依赖，并为 MCP 子进程补齐依赖闭包。
3. 附带当前的 Node.js 可执行文件、MCP 服务、业务技能和演示课程。
4. 用空数据冷启动，完成一次登录并确认 3 个 MCP 服务都已连接。

Windows x64 实测：

| 指标 | 数值 |
| --- | ---: |
| 完整 `node_modules` | 461.4 MB |
| 便携版应用 | 40.1 MB（缩小 91%） |
| 附带的 Node.js 运行时 | 88.5 MB |
| 空数据首次启动到登录成功（含初始化数据库） | 2.5 s |
| 再次启动到服务就绪 | 约 1.3 s |

使用说明：

- 复制 `.env.example` 为 `.env`，填入模型地址后重启。不配置模型时，课程、作业、测评和关键词检索仍可使用。
- 数据、会话密钥和窗口配置都在包内的 `data/`。端口 3200 被占用时自动顺延。
- 重新打包时，旧包里的数据会移到旁边的 `*-data-<时间戳>` 目录。
- 便携包只能在相同操作系统和 CPU 架构上运行。目前只在 Windows 上验证过。
- 解析新上传的 PDF、渲染 PDF 页面图片需要目标机器装有 Python 和 PyMuPDF（`pip install pymupdf`），可用环境变量 `PYTHON` 指定解释器。

## 迁移数据

```bash
npm run backup                   # 在线备份数据库和上传的文件到 data/backups/
npm run backup -- --db-only      # 只备份数据库
npm run restore -- <备份目录>     # 先停止服务
npm run doctor                   # 在新机器上检查环境
```

备份使用 `VACUUM INTO` 生成一致的快照，运行中也可以执行。清单记录 SHA-256，恢复前校验，原数据库会另存一份。会话密钥和原始导入压缩包不进入备份，恢复后需要重新登录。模型配置 `.env` 需单独迁移。

便携版中直接运行 `runtime\node.exe scripts\backup.mjs`。也可以用 `--data <目录>` 让源码版和便携版指向同一份数据，同一时间只运行其中一个。

单门课程可以在课程页面导出为 JSON 课程包，包含章节、知识点、资料文本和题库，在另一个实例中导入。

## 可替换的外部依赖

| 依赖 | 接口约定 | 缺失时 |
| --- | --- | --- |
| 对话模型 | OpenAI 兼容 `/chat/completions`，支持工具调用 | 平台页面可用，对话不可用 |
| 向量模型 | OpenAI 兼容 `/embeddings` | BM25 + 特征重排 |
| 重排模型 | Cohere / Jina / vLLM 风格 `/rerank`，或 `scripts/bench/rerank-server.py`（不含在便携包内） | 本地特征重排，或用对话模型级联重排 |
| Office 转 PDF | Windows 上的 Office、LibreOffice 或无头浏览器 | 显示提取的文本 |
| 桌面窗口 | Electron、Edge、Chrome、Chromium | 提示用任意浏览器打开 |

## 部署

生产运行 `npm run build && npm run start`。`GET /api/health` 可作为存活探针。仓库暂未提供 Dockerfile，因为开发环境没有 Docker，无法验证。
