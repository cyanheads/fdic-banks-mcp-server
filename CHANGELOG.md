# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.5.0](changelog/0.5.x/0.5.0.md) — 2026-12-14 · ⚠️ Breaking

Group Call Reports by quarter or headquarters state and see how many banks reported each total.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-11-25 · ⚠️ Breaking

City and county filters match St./Saint, Ste./Sainte, Ft./Fort, and Mt./Mount spellings and per-state county suffixes; fdic_search_institutions pages return each match once; 11 securities, capital, CRE, and farm metrics; fdic_dataframe_query refuses metadata-view names as aliases; mcp-ts-core 0.13.22.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-10-28 · ⚠️ Breaking

New fdic_get_institution_history tool for mergers, failures, renames, and charter changes; a published skill resource; offset paging for financials and deposits; numbers at full precision and table cells that keep line breaks; concurrent dataframe saves no longer lost; mcp-ts-core 0.13.18.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-10-16 · ⚠️ Breaking

Bounded reads disclose deferred selections and failure totals preserve missing amounts.

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-10-09 · 🛡️ Security

Moves to mcp-ts-core 0.13.14: tool errors carry a request id; a numeric string for cert, an integer for name, and null at an optional key are repaired; fdic_dataframe_drop gives its own recovery for an expired canvas; table cells escape backslashes; the image drops musl bindings.

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-09-26

The Docker image now publishes to GHCR for linux/amd64 and linux/arm64: production dependencies install on the build platform, so no JavaScript runs under QEMU.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-09-26

First public release: ten tools over FDIC BankFind — institution search, quarterly Call Report financials, peer comparison, multi-bank panels, failures since 1934, and Summary of Deposits market share, with oversized results staged as SQL-queryable dataframes.
