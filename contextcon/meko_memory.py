"""Meko shared-memory layer for Riwaq + Wanas (ContextCon submission).

Two backends behind one interface:

- ``MekoMcpBackend``: real Meko Cloud over its MCP endpoint
  (https://mcp.mekodata.ai/mcp), JSON-RPC 2.0 ``tools/call`` with a Bearer
  API key read from the environment only. Never prints or stores the key.
- ``LocalSimulationBackend``: a clearly-labelled local simulation of the
  same datapack semantics (private per-agent memory, one-way promotion to
  shared knowledge, context search, conversation + decision traces) backed
  by SQLite, so the demo and tests run with no account and no key.

Governance model (the point of the project):
- Each agent (``riwaq``, ``wanas``) writes private memories under its own
  ``agent_id``. Private memory is never visible to the other agent.
- A memory becomes shared only through an explicit ``promote`` step, which
  in live mode maps to Meko's ``memory_promote`` (owner/maintainer only,
  one-way). Nothing is shared automatically.
- Every shared recall carries a decision trace: who learned it, who
  promoted it, who recalled it, and the relevance score.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import time
import urllib.request
import uuid
from dataclasses import dataclass, field

MEKO_MCP_URL = "https://mcp.mekodata.ai/mcp"
AGENTS = ("riwaq", "wanas")


@dataclass
class Memory:
    id: str
    agent_id: str
    text: str
    visibility: str  # "private" | "shared"
    score: float = 0.0
    metadata: dict = field(default_factory=dict)


@dataclass
class Trace:
    ts: float
    actor: str
    action: str
    detail: str


def _tokens(text: str) -> set[str]:
    return set(re.findall(r"[\w\u0600-\u06FF]+", text.lower()))


class LocalSimulationBackend:
    """SQLite simulation of a Meko datapack. Labelled simulation, not Meko."""

    mode = "local-simulation"

    def __init__(self, db_path: str = ":memory:"):
        self.conn = sqlite3.connect(db_path)
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS memories(
              id TEXT PRIMARY KEY, agent_id TEXT, text TEXT,
              visibility TEXT, metadata TEXT, ts REAL);
            CREATE TABLE IF NOT EXISTS conversations(
              id TEXT PRIMARY KEY, agent_id TEXT, title TEXT, ts REAL);
            CREATE TABLE IF NOT EXISTS turns(
              conversation_id TEXT, input TEXT, output TEXT, reasoning TEXT, ts REAL);
            CREATE TABLE IF NOT EXISTS traces(
              ts REAL, actor TEXT, action TEXT, detail TEXT);
            """
        )

    def _trace(self, actor, action, detail):
        self.conn.execute("INSERT INTO traces VALUES (?,?,?,?)",
                          (time.time(), actor, action, detail))
        self.conn.commit()

    def memory_add(self, agent_id: str, text: str, metadata: dict | None = None) -> Memory:
        assert agent_id in AGENTS, f"unknown agent {agent_id}"
        mid = uuid.uuid4().hex
        self.conn.execute("INSERT INTO memories VALUES (?,?,?,?,?,?)",
                          (mid, agent_id, text, "private",
                           json.dumps(metadata or {}), time.time()))
        self.conn.commit()
        self._trace(agent_id, "memory_add", mid)
        return Memory(mid, agent_id, text, "private", metadata=metadata or {})

    def memory_promote(self, actor: str, memory_ids: list[str]) -> list[str]:
        """One-way private -> shared, mirroring Meko memory_promote."""
        promoted = []
        for mid in memory_ids:
            cur = self.conn.execute(
                "UPDATE memories SET visibility='shared' WHERE id=? AND visibility='private'",
                (mid,))
            if cur.rowcount:
                promoted.append(mid)
        self.conn.commit()
        self._trace(actor, "memory_promote", ",".join(promoted))
        return promoted

    def memory_search(self, agent_id: str, query: str, limit: int = 10) -> list[Memory]:
        """Own private + all shared. The other agent's private is invisible."""
        q = _tokens(query)
        rows = self.conn.execute(
            "SELECT id, agent_id, text, visibility, metadata FROM memories "
            "WHERE visibility='shared' OR agent_id=?", (agent_id,)).fetchall()
        out = []
        for mid, owner, text, vis, meta in rows:
            overlap = len(q & _tokens(text))
            if overlap:
                out.append(Memory(mid, owner, text, vis,
                                  score=overlap / max(len(q), 1),
                                  metadata=json.loads(meta)))
        out.sort(key=lambda m: -m.score)
        self._trace(agent_id, "memory_search", query)
        return out[:limit]

    def context_search(self, agent_id: str, query: str, limit: int = 10) -> dict:
        mem = self.memory_search(agent_id, query, limit)
        q = _tokens(query)
        conv = [r for r in self.conn.execute(
            "SELECT conversation_id, input, output FROM turns").fetchall()
            if q & _tokens(r[1] + " " + r[2])]
        return {
            "memory": [m.__dict__ for m in mem],
            "knowledge_base": [m.__dict__ for m in mem if m.visibility == "shared"],
            "conversation": [{"conversation_id": c, "input": i, "output": o}
                             for c, i, o in conv[:limit]],
            "match_quality": "high" if mem and mem[0].score >= 0.5 else "low",
        }

    def conversation_create(self, agent_id: str, title: str) -> str:
        cid = uuid.uuid4().hex
        self.conn.execute("INSERT INTO conversations VALUES (?,?,?,?)",
                          (cid, agent_id, title, time.time()))
        self.conn.commit()
        return cid

    def conversation_add_message(self, conversation_id: str, input_: str,
                                 output: str, reasoning: str = "") -> None:
        self.conn.execute("INSERT INTO turns VALUES (?,?,?,?,?)",
                          (conversation_id, input_, output, reasoning, time.time()))
        self.conn.commit()

    def traces(self) -> list[Trace]:
        return [Trace(*r) for r in self.conn.execute(
            "SELECT ts, actor, action, detail FROM traces ORDER BY ts")]


class MekoMcpBackend:
    """Real Meko Cloud via MCP tools/call. Key from env only, never logged."""

    mode = "meko-cloud"

    def __init__(self, datapack_id: str | None = None,
                 url: str = MEKO_MCP_URL, api_key: str | None = None):
        self.url = url
        self.datapack_id = datapack_id or os.environ.get("MEKO_DATAPACK_ID")
        self._key = api_key or os.environ.get("MEKO_API_KEY")
        if not self._key:
            raise RuntimeError(
                "MEKO_API_KEY is not set. Create one in the Meko portal "
                "(Settings > API Keys) and export it; never commit it.")
        self._id = 0

    def _call(self, tool: str, arguments: dict) -> dict:
        self._id += 1
        if self.datapack_id:
            arguments.setdefault("datapack_id", self.datapack_id)
        payload = json.dumps({
            "jsonrpc": "2.0", "id": self._id, "method": "tools/call",
            "params": {"name": tool, "arguments": arguments},
        }).encode()
        req = urllib.request.Request(self.url, data=payload, method="POST")
        req.add_header("Content-Type", "application/json")
        req.add_header("Accept", "application/json, text/event-stream")
        req.add_header("Authorization", f"Bearer {self._key}")
        with urllib.request.urlopen(req, timeout=60) as resp:
            body = resp.read().decode()
        # Streamable HTTP may answer as SSE; take the last data: line.
        if body.lstrip().startswith("event:") or "\ndata:" in body:
            lines = [l[5:].strip() for l in body.splitlines()
                     if l.startswith("data:")]
            body = lines[-1] if lines else body
        data = json.loads(body)
        if "error" in data:
            raise RuntimeError(f"Meko {tool} error: {data['error']}")
        return data.get("result", {})

    def memory_add(self, agent_id: str, text: str, metadata: dict | None = None) -> dict:
        return self._call("memory_add", {
            "text": text, "agent_id": agent_id, "metadata": metadata or {}})

    def memory_promote(self, actor: str, memory_ids: list[str]) -> dict:
        return self._call("memory_promote", {
            "memory_ids": memory_ids, "agent_id": actor})

    def memory_search(self, agent_id: str, query: str, limit: int = 10) -> dict:
        return self._call("memory_search", {
            "query": query, "agent_id": agent_id, "limit": limit})

    def context_search(self, agent_id: str, query: str, limit: int = 10) -> dict:
        return self._call("context_search", {
            "query": query, "agent_id": agent_id, "limit": limit})

    def conversation_create(self, agent_id: str, title: str) -> dict:
        return self._call("conversation_create", {
            "agent_id": agent_id, "title": title,
            "session_id": f"riwaq-wanas-{uuid.uuid4().hex[:12]}"})

    def conversation_add_message(self, conversation_id: str, input_: str,
                                 output: str, reasoning: str = "") -> dict:
        return self._call("conversation_add_message", {
            "conversation_id": conversation_id, "input": input_,
            "output": output, "reasoning": reasoning})


class SharedMemory:
    """Riwaq + Wanas on one datapack: private minds, governed sharing."""

    def __init__(self, backend=None):
        self.backend = backend or LocalSimulationBackend()

    @property
    def mode(self) -> str:
        return self.backend.mode

    def learn(self, agent_id: str, text: str, **meta):
        return self.backend.memory_add(agent_id, text, meta)

    def share(self, actor: str, memory_ids: list[str]):
        """Explicit promotion only. The owner approves; agents propose."""
        return self.backend.memory_promote(actor, memory_ids)

    def recall(self, agent_id: str, query: str, limit: int = 10):
        return self.backend.context_search(agent_id, query, limit)


def from_env() -> SharedMemory:
    """Live Meko if MEKO_API_KEY is set, labelled simulation otherwise."""
    if os.environ.get("MEKO_API_KEY"):
        return SharedMemory(MekoMcpBackend())
    return SharedMemory(LocalSimulationBackend(
        os.environ.get("RIWAQ_MEKO_SIM_DB", ":memory:")))
