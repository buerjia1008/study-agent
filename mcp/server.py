"""Minimal MCP-style stdio server exposing Study Agent tools over HTTP.

This keeps the public protocol surface small: initialize, tools/list, tools/call.
The Next.js app must already be running and the caller must pass STUDY_AGENT_COOKIE.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.request

BASE = os.environ.get("STUDY_AGENT_BASE", "http://127.0.0.1:3000")
COOKIE = os.environ.get("STUDY_AGENT_COOKIE", "")

TOOLS = [
    {"name": "list_homework", "description": "查询当前学生未交作业", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "list_scores", "description": "查询当前学生测验成绩", "inputSchema": {"type": "object", "properties": {}}},
    {
        "name": "search_materials",
        "description": "检索课程资料",
        "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
    },
    {
        "name": "ask_study_agent",
        "description": "把自然语言任务交给 Study Agent 编排器",
        "inputSchema": {"type": "object", "properties": {"question": {"type": "string"}}, "required": ["question"]},
    },
]


def rpc_result(id_, result):
    return {"jsonrpc": "2.0", "id": id_, "result": result}


def call_agent(question: str) -> dict:
    req = urllib.request.Request(
        BASE + "/api/agent/chat",
        data=json.dumps({"question": question}).encode("utf-8"),
        headers={"Content-Type": "application/json", "Cookie": COOKIE},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def handle(msg: dict) -> dict | None:
    method = msg.get("method")
    id_ = msg.get("id")
    if method == "initialize":
        return rpc_result(id_, {"protocolVersion": "2024-11-05", "serverInfo": {"name": "study-agent", "version": "0.1.0"}, "capabilities": {"tools": {}}})
    if method == "tools/list":
        return rpc_result(id_, {"tools": TOOLS})
    if method == "tools/call":
        params = msg.get("params") or {}
        name = params.get("name")
        args = params.get("arguments") or {}
        mapping = {
            "list_homework": "我还有多少作业没交？",
            "list_scores": "我的测验成绩是多少？",
            "search_materials": args.get("query") or "",
            "ask_study_agent": args.get("question") or "",
        }
        question = mapping.get(name)
        if question is None:
            return {"jsonrpc": "2.0", "id": id_, "error": {"code": -32601, "message": f"unknown tool {name}"}}
        data = call_agent(question)
        text = next((e.get("text") for e in data.get("events", []) if e.get("type") == "answer"), json.dumps(data, ensure_ascii=False))
        return rpc_result(id_, {"content": [{"type": "text", "text": text}]})
    if method == "notifications/initialized":
        return None
    if id_ is None:
        return None
    return {"jsonrpc": "2.0", "id": id_, "error": {"code": -32601, "message": f"unknown method {method}"}}


def main() -> None:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        out = handle(msg)
        if out is not None:
            sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
