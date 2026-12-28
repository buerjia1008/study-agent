const { app, BrowserWindow, shell, session } = require("electron");

const url = process.env.STUDY_DESKTOP_URL;
if (!url) app.exit(1);

app.whenReady().then(() => {
  const origin = new URL(url).origin;
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    title: "智学",
    autoHideMenuBar: true,
    backgroundColor: "#ffffff",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url: target }) => {
    try {
      const u = new URL(target);
      if (u.origin === origin) return { action: "allow" };
      if (u.protocol === "https:" || u.protocol === "http:") shell.openExternal(target);
    } catch {}
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, target) => {
    try {
      const u = new URL(target);
      if (u.origin !== origin) {
        event.preventDefault();
        if (u.protocol === "https:" || u.protocol === "http:") shell.openExternal(target);
      }
    } catch {
      event.preventDefault();
    }
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    let allowed = false;
    try {
      allowed = new URL(webContents.getURL()).origin === origin &&
        ["clipboard-sanitized-write", "fullscreen"].includes(permission);
    } catch {}
    callback(allowed);
  });

  win.loadURL(url);
});

app.on("window-all-closed", () => app.quit());
