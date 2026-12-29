# 智学桌面应用

双击 `desktop/start-windows.bat`，或在项目根目录运行：

```powershell
npm run desktop
```

启动器会启动本地 Next.js 服务，并打开独立应用窗口。关闭窗口后，启动器会停止由它启动的服务。

- 已安装 Electron 时使用 Electron；否则使用 Microsoft Edge 或 Google Chrome 的应用窗口模式。
- 存在生产构建（`.next/BUILD_ID`）时使用生产模式，否则使用开发模式。
- `npm run desktop -- --dev`：强制使用开发模式。
- `npm run desktop -- --port 3200`：指定端口。
- `npm run desktop -- --browser`：强制使用 Edge/Chrome。

可选：安装 Electron 后再次启动即可使用 Electron：

```powershell
npm install --save-dev electron
```
- `npm run desktop -- --data D:\study-data`：指定数据目录。
- `npm run desktop -- --no-window`：只启动服务。

macOS 和 Linux 可运行 `sh start.sh`。

## 便携版

`npm run package` 会在 `release/` 下生成自带 Node.js 运行时的便携包。把整个文件夹拷到同一操作系统和架构的电脑上，双击 `Start.bat`（或运行 `./start.sh`）即可使用。数据保存在包内的 `data/` 目录。详见 [便携运行与迁移](../docs/PORTABILITY.md)。
