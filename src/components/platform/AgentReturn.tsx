"use client";

import { ArrowLeft, Sparkles } from "lucide-react";
import { hrefFor, type NavParams } from "../shared/api";
import { useApp } from "./context";

export function agentOrigin(params: Record<string, string>): NavParams {
  if (params.from !== "agent") return {};
  return { from: "agent", conversation: params.conversation || undefined };
}

export default function AgentReturn() {
  const { params, navigate } = useApp();
  if (params.from !== "agent") return null;
  const target: NavParams = params.conversation ? { conversation: params.conversation } : {};
  return (
    <div className="bx-agent-return">
      <span><Sparkles size={16} />你正在从智能助手打开的任务中学习，完成后可以返回原对话继续。</span>
      <a
        className="btn btn-primary btn-sm"
        href={hrefFor("agent", target)}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          navigate("agent", target);
        }}
      >
        <ArrowLeft size={14} />返回智能助手
      </a>
    </div>
  );
}
