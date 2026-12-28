# NEXHR Deslopify — Gates, Checklists & Invariants

## Severity Tiers

| Tier | Label | Shipping Rule | Examples |
| --- | --- | --- | --- |
| **P0** | Blocking | **Any 1 `FAIL` blocks shipping** | Broken statutory invariant (`22:00-06:00` night window), forbidden `@ui-sdk/` import, hardcoded FX fallback (`4050`/`4100`), missing RLS / tenant isolation, payroll math using JS float instead of `decimal.js`, failing `check:layers`, dead security/auth guard, `R-25` unreadable contrast failure |
| **P1** | High | **3+ `FAIL` blocks shipping** | Unexposed backend endpoint with no Orval/UI consumer or waiver, client-side filtering/sorting of API datasets, raw color leakage outside allowlist, raw `<table>`/`<select>`/`<input>` bypassing `components/ui/` or `components/workspace/`, `as any` / `: any` casts, `R-03` mobile overflow or `<44px` tap target, `R-24` dead nav link, `R-17` fake KPI stat, undocumented `deslop-ignore-next-line:` |
| **P2** | Polish | Track & fix in follow-up | `TODO`/`FIXME` stubs, `console.log` in non-test code, chatty comments, minor Khmer line-height tightening, missing `tabular-nums` on secondary counts, Tier-2 UI density/spacing polish, copy filler words |

## NEXHR Non-Negotiable Invariants

- **Cambodian Statutory Night Window**: Strictly **`22:00–05:00`** (7 hours). Any occurrence of `22:00–06:00` or `22:00-06:00` is a **P0** violation.
- **Currency & Payroll Arithmetic**: Always use **`decimal.js`** (`Decimal`) for KHR/USD wages, overtime, NSSF ceilings, GDT ToS brackets, Prakas 443 156-day divisor, FDC 24-month cap, and 100 KHR rounding. Never use native IEEE-754 floats for payroll math or hardcode FX fallbacks like `4050` / `4100`.
- **Multi-Tenant Isolation (RLS)**: Every DB query runs inside tenant-scoped RLS context; no cross-tenant cache keys or `sessionStorage` keys (always scope by `tenantId:userId`).
- **API Contract Source of Truth**: **Orval** generates `nexhr-web/src/lib/api/generated/**` from OpenAPI 3.1. Never hand-edit generated files or bypass Orval with ad-hoc `fetch('/api/v1/...')`.
- **Maps & Geofencing**: Use **MapLibre + PMTiles** only. Keep map/print palette allowlists strictly isolated to `globals.css`, `print-pages.ts`, and `map/geofences.ts`.
- **Forbidden Packages**: **No `@ui-sdk/react` / `@ui-sdk/*`** imports anywhere in `nexhr-web`.

## Intentionality Test (Run on Every UI Element)

Before keeping a visual element, ask:
1. Does it expose real tenant data or trigger a real backend-backed action?
2. Does removing it degrade clarity, accessibility, or speed for an HR operator?
3. If the answer to both is **no**, delete it.

Tier-1 auto-fail tells:
- Single-side `border-l-4` accent stripes on cards
- `animate-pulse` on non-skeleton elements ("fake Live dots")
- Decorative `Cmd+K` / `Ctrl+K` pills without a working Omnibox
- Nested card-in-card borders, glowing gradient orbs, pill gradient CTAs
- All-caps tracked eyebrow labels on every section
- Copy spam: em-dashes, *seamlessly*, *supercharge*, *leverage*, *delve*

## Brand-Swap Test

Imagine replacing the NEXHR logo and brand name with a random SaaS vendor:
- Can you still tell this is a **Cambodian multi-tenant enterprise HRIS** built on the **Win 11 Fluent 2 / Chrome Multi-Tab** workbench shell?
- Does it show real bilingual EN/KH typography, crisp `tabular-nums` KHR/USD figures, dense data tables, and quiet Mica Alt elevation?
- If not, strip generic SaaS decoration and anchor back to `DESIGN.md`.

## Delivery Gate Scorecard Template

Copy into PR description or review note before merging:

```markdown
### NEXHR Deslopify Delivery Gate
- Date / Scope: <branch or PR>
- `audit-deslop.mjs --strict`: PASS | FAIL | UNVERIFIED (P0: _, P1: _, P2: _)
- `pnpm run check:layers`: PASS | FAIL | N/A | UNVERIFIED

| Gate | Sev | Status | Evidence / Notes |
| --- | --- | --- | --- |
| Statutory invariants (22:00-05:00, decimal.js, no FX fallback) | P0 | PASS/FAIL/N/A/UNVERIFIED | |
| Multi-tenant RLS & WORM statutory override integrity | P0 | PASS/FAIL/N/A/UNVERIFIED | |
| No `@ui-sdk/*` imports & Orval contract parity | P0 | PASS/FAIL/N/A/UNVERIFIED | |
| R-25 WCAG AA contrast (`>=4.5:1` text, `>=3:1` UI) | P0 | PASS/FAIL/N/A/UNVERIFIED | |
| 100% Backend-to-Frontend exposure (or explicit waiver) | P1 | PASS/FAIL/N/A/UNVERIFIED | |
| Backend-first search/filter/sort/pagination (`ListQueryDto`) | P1 | PASS/FAIL/N/A/UNVERIFIED | |
| DESIGN.md token discipline (zero raw color leakage) | P1 | PASS/FAIL/N/A/UNVERIFIED | |
| 3-Tier component discipline (no raw table/select/input) | P1 | PASS/FAIL/N/A/UNVERIFIED | |
| R-03 Mobile `>=44px` tap targets & zero horizontal overflow | P1 | PASS/FAIL/N/A/UNVERIFIED | |
| R-17 No unverified/fake KPI stats & R-24 no dead links | P1 | PASS/FAIL/N/A/UNVERIFIED | |
| Code & diff anti-slop (`any`, `try/catch`, comments) | P1 | PASS/FAIL/N/A/UNVERIFIED | |
| Bilingual EN/KH line-height & `tabular-nums` | P2 | PASS/FAIL/N/A/UNVERIFIED | |
| Copy hygiene (no hype verbs / em-dash spam) | P2 | PASS/FAIL/N/A/UNVERIFIED | |

**Verdict**: SHIP READY | BLOCKED (reason: ___)
```
