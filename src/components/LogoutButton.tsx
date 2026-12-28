"use client";

export function LogoutButton() {
  return (
    <button
      className="ghost"
      onClick={async () => {
        await fetch("/api/auth/logout", { method: "POST" });
        window.location.href = "/login";
      }}
    >
      退出
    </button>
  );
}
