import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { LogoutButton } from "@/components/LogoutButton";

export default async function ShellLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const links = [
    ["/agent", "Study Agent"],
    ["/dashboard", "学习台"],
    ["/library", "资料库"],
    ["/homework", "作业与成绩"],
    ["/assessment", "学前学后测评"],
    ["/ability", "能力测评"],
  ];
  if (user.role !== "student") links.push(["/classes", "班级学情"]);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div>
          <div className="brand">Study Agent</div>
          <div className="muted">{user.real_name} · {user.role === "student" ? "学生" : "教师"}</div>
        </div>
        <nav className="nav">
          {links.map(([href, label]) => (
            <Link key={href} href={href}>{label}</Link>
          ))}
        </nav>
        <LogoutButton />
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}
