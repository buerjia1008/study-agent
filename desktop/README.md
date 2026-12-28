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
