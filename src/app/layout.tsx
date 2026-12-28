import type { ReactNode } from "react";
import "katex/dist/katex.min.css";
import "./globals.css";
import { FeedbackProvider } from "@/components/shared/ui";

export const metadata = {
  title: "智学 Study Agent",
  description: "面向学生和教师的智慧教学与学习平台",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body><FeedbackProvider>{children}</FeedbackProvider></body>
    </html>
  );
}
