# Rolling correlations and pair hedges, v0.1.0

## Goal
Ship a keyless multi-venue scanner as a strict TypeScript ESM library and CLI, with reviewable two-leg hedge plans.

## Decisions
- Use the ten requested SDKs directly. Isolate venue errors, normalize closed candles to UTC, and join only consecutive log returns. Report missing estimates explicitly.
- Compare recent windows with preceding baselines, rank persistent correlation drops and flips, and include spread deviations. Estimate hedges against BTC or a second asset.
- Use venue metadata and decimal rounding. Default to preview. Require live opt-in, confirmation and environment credentials for private operations. Bound exposure with atomic, durable reservations and retain uncertain outcomes. Only cancel credential-matched journal orders through their SDK.
- Publish compiled JS and declarations. Document actual attribution, Hyperliquid fees, data limitations and recovery.

## Acceptance criteria
Matrix, scan, bounded watch, plan and cancel-owned work via CLI with structured output. Library consumers can fetch, analyze, plan and execute. Every venue has offline public and signed wire coverage. No private traffic in preview. Enforce $100 per order, $250 rolling hour, $500 UTC day and three pending orders.

## Test plan
Use deterministic fixtures and loopback HTTP for parsing, attribution, statistics, CLI behavior and execution failure cases. Run strict typecheck, build, lint and offline suite. Verify the gated live test refuses to run by default. Inspect packed contents and smoke test CLI, ESM and consumer types in an isolated install.
