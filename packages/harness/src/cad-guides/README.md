# SolidCraft modeling guides

These are SolidCraft's agent skills (`skills/solidcraft-*/SKILL.md` and `reference.md`) from release
v0.52.0 of https://github.com/tangency-labs/solidcraft, unchanged. SolidCraft is licensed under the MIT
License or the Apache License 2.0, at your option; copyright (c) 2026 SolidCraft contributors.

cockpit's agent reads them with the `cad_guide` tool (`../cad.ts`). They name SolidCraft's MCP tools
(`batch`, `execute`, `measure`, `inspect_design`, `body_topology`, `set_parameter`, `screenshot`,
`skill_reference`); `cad.ts` tells the agent which cockpit tool or command stands for each.

Update them together with `SOLIDCRAFT_VERSION` in `apps/service/src/solidcraft.ts`.
