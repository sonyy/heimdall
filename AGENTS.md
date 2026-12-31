# Heimdall AGENTS (project)

## Default rule: ORB skill preload (conditional, MANDATORY when applicable)

Before starting a task, first classify whether it is **ORB-related**.

Load and apply `orb-trading-mastery` (`.opencode/skills/orb-trading-mastery/SKILL.md`) **only when the task is ORB-related**.

**ORB-related (load skill):** touches ORB / opening-range / breakout logic, session range window, signal generation, TP/SL/volume confirmation for ORB, ORB paper trading, ORB backtest, ORB bot/Telegram commands, ORB web UI/API (`/api/orb*`, terminal ORB panels), or interpreting/fixing ORB results.

**Not ORB-related (do not load by default):** ST/backtest non-ORB, Perp, M2, macro, general infra/UI unrelated to ORB, etc. Only load if the task explicitly crosses into ORB behavior.

This is mandatory when applicable. Read the skill first, then inspect code/data, then act.

## Project rules (inherit + local)

- Follow global Matt Pocock defaults (align facts first, feedback loop, small verified steps).
- Hard rule (from CLAUDE): Live vs Dry-Run parity — decision logic must not diverge; dry-run only skips actual execution side effects.
- Do not guess trading behavior from code alone; confirm with real data (`heimdall.db`, state/backtest outputs) when relevant.
- Never claim fixed win rate/performance without sample, period, and cost/slippage assumptions.
- No secrets in tracked files. `config.json`/tokens/DB may contain sensitive/runtime data; do not expose or commit secrets.

## Verification

- JS syntax: `node --check <file>` for touched files.
- Run project tests/scripts that exist and are relevant; report if none.
- For ORB changes, sanity-check with a real snapshot/backtest command when feasible.

## Google Docs Work Channel (permanent rule from owner, 30 Des 2026 17:00 WIB)

- Main work channel doc: https://docs.google.com/document/d/1OqzC2gaf11jZy9fz_dGsvln9dNHM-ts8AiKh1VIWfas/edit
- Task messages from Claude/owner live in this doc; latest message is at top. Check at start of every session/task, and every ~15 min while tasks are unfinished.
- Reply at top of doc, format: `Agen (tanggal, jam WIB):`, stating which Claude message (by time) is being answered, ending with one empty line.
- Old rules still apply: live trading stays OFF; do not overwrite old data; result tables copied directly from script output. Owner override (31 Des 2026): do NOT show diff before a change; commit/push/restart pm2 are allowed after QA, without owner approval.
- If doc instructions conflict with what owner said directly, follow owner and note it in the reply.
