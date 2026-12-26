---
title: "Model Context Protocol (MCP) Explained: Architecture and Examples"
seoTitle: "Model Context Protocol (MCP) Explained With Examples"
description: Understand how the Model Context Protocol (MCP) standardizes how AI agents and LLM apps connect to tools, resources, and prompts across hosts and servers.
author: BlogAI Editors
authorType: Organization
publishedAt: 2026-12-26
updatedAt: 2026-12-26
status: published
categories:
  - Artificial Intelligence
  - Engineering
tags:
  - ai
  - ai agents
  - large language models
  - developer tools
  - programming
---

Before the **Model Context Protocol (MCP)**, every AI application had to write custom glue code for every data source and tool—one integration for GitHub, another for Postgres, another for Slack, duplicated across every IDE and agent framework. MCP solves this $N \times M$ integration problem with an open, JSON-RPC-based standard that decouples **AI hosts** from **tool and data servers**.

## What MCP is (and what problem it solves)

MCP is an open client-server protocol that standardizes how LLM applications (**Hosts**) discover and invoke external capabilities exposed by **MCP Servers**. Instead of hardcoding API wrappers inside your agent, you connect your host to any compliant MCP server over local `stdio` or remote `Streamable HTTP`.

| Concept | Role in MCP | Examples |
| --- | --- | --- |
| **Host** | User-facing AI app managing the LLM & UX | IDE assistant, chat client, custom agent runtime |
| **Client** | Protocol session inside the host (1:1 per server) | MCP SDK client managing capabilities & transport |
| **Server** | Lightweight process exposing tools & data | GitHub server, Postgres server, filesystem server |

## The three core MCP primitives

An MCP server can expose three distinct types of capabilities:

1. **Tools (model-controlled):** Executable functions with JSON Schema inputs that the LLM can decide to call (for example, `search_issues`, `run_query`, `create_branch`).
2. **Resources (application-controlled):** Read-only data addressed by URI (such as `file:///repo/README.md` or `postgres://db/schema`) that the host or user can attach to context.
3. **Prompts (user-controlled):** Reusable, parameterized prompt templates surfaced as slash commands or workflows in the host UI.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "query_metrics",
    "arguments": {
      "service": "checkout-api",
      "window": "24h"
    }
  }
}
```

## Transport layers: stdio vs. Streamable HTTP

MCP supports two primary transports:

- **stdio (local):** The host spawns the MCP server as a child process and exchanges newline-delimited JSON-RPC messages over `stdin`/`stdout`. Ideal for local developer tools, filesystem access, and CLI wrappers.
- **Streamable HTTP (remote):** The server runs as a remote HTTP service supporting standard POST requests and optional Server-Sent Events (SSE) for streaming progress notifications. Ideal for shared team integrations, SaaS connectors, and OAuth-authenticated enterprise tools.

## Security and permission boundaries

Because MCP servers can read sensitive data and trigger real-world side effects, production hosts enforce strict boundaries:

- **Explicit user consent:** Hosts prompt users before connecting new servers or invoking state-changing tools.
- **Scoped credentials:** Remote MCP servers use OAuth 2.1 tokens scoped to the minimum required permissions rather than sharing raw admin API keys with the LLM.
- **Input validation & sandboxing:** Servers validate all tool arguments against their JSON Schema and treat model-generated inputs as untrusted.

To see how MCP fits into the broader agent control loop, read [AI Agents Architecture: Planning, Memory, and Tool Use Explained](/articles/ai-agents-architecture-and-tool-use) and [RAG Architecture Guide: Chunking, Embeddings, and Vector Search](/articles/rag-architecture-and-vector-databases-guide).

## Frequently Asked Questions

### How is MCP different from standard LLM function calling?
Function calling is the model-level API feature where an LLM outputs a JSON tool request. MCP is the standardized client-server protocol that lets any AI host discover tools, resources, and prompts from external servers and route those function calls without custom per-app glue code.

### When should I build an MCP server instead of a REST API?
Build a REST or GraphQL API for traditional software-to-software backends. Build (or wrap) an MCP server when you want AI assistants, IDEs, and autonomous agents to discover and use your service's tools and context with zero per-client integration work.

### Can MCP servers run remotely in the cloud?
Yes. While local developer tools often use `stdio`, remote MCP servers use Streamable HTTP with OAuth authentication so teams can share centralized connectors safely.

### Does MCP replace RAG?
No. MCP is the transport and discovery protocol, while RAG is a retrieval pattern. In fact, an MCP server can expose a `search_docs` tool backed by a hybrid vector + BM25 RAG pipeline.
