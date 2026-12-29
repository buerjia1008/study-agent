"""Minimal local cross-encoder service speaking the `/rerank` contract used by RERANK_API_BASE.

    pip install torch transformers
    python scripts/bench/rerank-server.py --model BAAI/bge-reranker-v2-m3 --port 8765
    RERANK_API_BASE=http://127.0.0.1:8765 RERANK_MODEL=bge-reranker-v2-m3

Scores are raw logits; the retrieval pipeline normalises them per query. Binds to loopback only.
"""
import argparse
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer

ap = argparse.ArgumentParser()
ap.add_argument("--model", required=True, help="model id or local directory")
ap.add_argument("--port", type=int, default=8765)
ap.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
ap.add_argument("--max-length", type=int, default=512)
ap.add_argument("--batch", type=int, default=8)
a = ap.parse_args()

tok = AutoTokenizer.from_pretrained(a.model)
dtype = torch.float16 if a.device.startswith("cuda") else torch.float32
try:
    model = AutoModelForSequenceClassification.from_pretrained(a.model, dtype=dtype)
except TypeError:  # older transformers
    model = AutoModelForSequenceClassification.from_pretrained(a.model, torch_dtype=dtype)
model = model.to(a.device).eval()
lock = threading.Lock()


@torch.inference_mode()
def score(query, docs):
    # Group passages of similar length to cut padding.
    order = sorted(range(len(docs)), key=lambda i: len(docs[i]))
    out = [0.0] * len(docs)
    for s in range(0, len(order), a.batch):
        idx = order[s:s + a.batch]
        enc = tok([[query, docs[i]] for i in idx], padding=True, truncation="longest_first",
                  max_length=a.max_length, return_tensors="pt").to(a.device)
        for i, v in zip(idx, model(**enc).logits.view(-1).float().tolist()):
            out[i] = v
    return out


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(200, {"ok": True, "device": a.device, "max_length": a.max_length})

    def do_POST(self):
        if not self.path.rstrip("/").endswith("/rerank"):
            return self.reply(404, {"error": "not found"})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            docs = [str(d) for d in body["documents"]]
            with lock:
                s = score(str(body["query"]), docs)
            results = sorted(({"index": i, "relevance_score": v} for i, v in enumerate(s)),
                             key=lambda r: -r["relevance_score"])
            self.reply(200, {"results": results[: int(body.get("top_n") or len(results))]})
        except Exception as e:  # the caller falls back to feature reranking
            self.reply(500, {"error": str(e)})

    def log_message(self, *args):
        pass


score("warmup", ["warmup passage"] * a.batch)
print(f"reranker ready on http://127.0.0.1:{a.port} ({a.device})", flush=True)
ThreadingHTTPServer(("127.0.0.1", a.port), Handler).serve_forever()
