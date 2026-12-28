import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Study Agent",
  description: "面向学生和教师的校园学习工作智能体",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
