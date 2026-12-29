# 前端组件约定

公共请求函数见 `src/components/shared/api.ts`。

## 平台前端提供

`src/components/shared/FilePreview.tsx` 默认导出：

```tsx
type Props = {
  fileId: string;
  initialPage?: number;
  compact?: boolean;
  onAskAgent?: (ctx: { file_id: string; page?: number; selection?: string }) => void;
};
```

`src/app/globals.css` 提供通用样式类：
`.btn`, `.btn-primary`, `.btn-ghost`, `.btn-danger`, `.btn-sm`, `.icon-btn`,
`.card`, `.input`, `.select`, `.textarea`, `.field`, `.badge`, `.tabs`, `.tab`, `.tab.active`,
`.modal-backdrop`, `.modal`, `.empty`, `.spinner`, `.row`, `.col`, `.muted`, `.markdown`。

## 智能体前端提供

`src/components/agent/AgentWorkspace.tsx` 默认导出：

```tsx
type Props = {
  user: any;
  courses: any[];
  navigate: Navigate;
  params?: Record<string, string>;
  compact?: boolean;
  courseId?: string;
  initialPrompt?: string;
  context?: { file_id?: string; page?: number; selection?: string };
};
```

`src/components/agent/BrowserPanel.tsx` 默认导出：

```tsx
type Props = {
  user: any;
  navigate: Navigate;
  initialUrl?: string;
  pageId?: string;
  onAskAgent?: (page: { id: string; url: string; title: string }) => void;
};
```

`src/components/agent/ToolsPanel.tsx` 默认导出：

```tsx
type Props = { user: any; navigate: Navigate };
```

智能体前端的专属样式写在 `src/components/agent/agent.css`，由智能体组件自行导入。

## 按需加载

业务视图通过 `src/components/shared/lazy.tsx` 加载。首页和登录页用到的小组件放在独立文件中，不要从体积较大的视图文件导入；跨视图共用的样式在入口引入。
