---
type: Agent Instructions
title: "Agent instructions for gentle-companion"
description: "What this file is, and why it no longer carries tool-generated rules. Codegraph answers the graph questions; the team board holds the agreements."
tags: [agents, instructions, codegraph, growndwork]
status: active
generated: { by: agent:ORQ/coordinator, at: 2026-12-08T23:59:00Z }
source: "gentle-companion/AGENTS.md"
---

# Agent instructions

**This file no longer carries instructions written by a tool.**

GitNexus used to write an "Always Do / Never Do" block here on every `analyze`, and on 2026-12-08 it was
removed by Ricardo's decision. Two reasons, both measured that day:

- **It ordered impact analysis before every edit and graph change analysis before every commit, and the
  index could not answer.** `impact "measure_peer"` and `impact "api_federation_import"` both returned
  `Target not found`, on functions the team had been working in all day: the index was from 2026-12-02,
  pointed at another branch, and 78 commits behind.
- **A rule that cannot be followed is ignored whole, and takes the other rules with it.**

**The tool is still installed and still available on demand** (`node .gitnexus/run.cjs …`, or the MCP
tools). Use it when the index is fresh and the question is blast radius; do not let it write policy.

**Codegraph, which ships inside gentle-shell, answers the same questions on the code this project
actually runs.** Prefer it.

**See `knowledge/operations/team-roster.md` for the agreements that are in force** — they are written by
the team, not generated.
