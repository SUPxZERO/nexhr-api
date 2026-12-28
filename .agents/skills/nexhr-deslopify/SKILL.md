---
name: nexhr-deslopify
description: Audit, gate, and clean NEXHR full-stack code and UI against AI slop, unexposed backend routes, client-side filtering, hardcoded policy constants, and Fluent 2 / DESIGN.md token violations. Use before merging features, during refactors, or when auditing nexhr-api and nexhr-web quality.
---

# NEXHR Deslopify

Operational anti-slop, architecture parity, and UI craft gate for **NEXHR** (`nexhr-api` + `nexhr-web`). Distilled from verified community patterns without installing third-party scripts or packages.

See [references/community-synthesis.md](references/community-synthesis.md) for source attribution and [references/gates-and-checklists.md](references/gates-and-checklists.md) for P0/P1/P2 rubrics, Delivery Gate scorecard, and NEXHR invariants.

## The 5 Pillars

1. **Code & Diff Anti-Slop** — Strip chatty narration comments, abnormal defensive `try/catch` on trusted paths, `as any` / `: any` casts, deep nesting (prefer early returns), orphaned helpers, `console.log`, and `TODO`/`FIXME` stubs.
2. **100% Backend-to-Frontend Exposure** — Every NestJS route under `nexhr-api/src/modules/**` must map to a generated Orval hook/fetcher in `nexhr-web/src/lib/api/generated/` and be intentionally consumed in `nexhr-web/src/components/` or `src/app/` (or explicitly marked internal/webhook/health).
3. **Backend-First Search / Filter / Sort / Pagination** — Server APIs own query filtering, bilingual EN+KH `q` search, sorting, facets, and cursor/limit pagination via `ListQueryDto`. UI components must not `.filter()`, `.sort()`, or `.toLowerCase().includes()` API-fetched datasets client-side (static UI option filtering requires `// deslop-ignore-next-line: <reason>`).
4. **Maximum Meta-Configurability + Statutory Sandbox Integrity** — Operational policies (workflows, leave types, FX rates, branding, feature flags, table columns) belong in tenant/branch metadata, never hardcoded constants. Cambodian statutory rules (22:00–05:00 night window, NSSF ceilings, GDT ToS brackets, Prakas 443 156-day divisor, FDC 24-month cap, 100 KHR rounding) stay locked behind Knowledge Prep + WORM audit flags.
5. **Win 11 Fluent 2 / Chrome DESIGN.md Token & 3-Tier Component Discipline + Bilingual Khmer/WCAG AA** — 3-layer Mica Alt shell (Base / Commanding / Content), 3-layer tokens (`Primitive -> Semantic -> Component`), elevation + 1px contour, `8px/4px/0px` radii, no raw hex/rgb/hsl or arbitrary Tailwind palette classes, no raw `<table>`/`<select>`/`<input>` bypassing `components/ui/` or `components/workspace/`, proper Khmer line-height, `tabular-nums` on money/metrics, mobile `>=44px` tap targets with zero horizontal overflow, WCAG AA (`>=4.5:1` text, `>=3:1` UI/large text).

## Operational Workflow

Follow the `scan -> status -> next -> review -> triage -> fix -> resolve -> rescan` loop:

### Step 1: Scan (Automated Deterministic Check)
Run the zero-dependency ESM scanner:

```bash
# Baseline report (exits 0)
node .agents/skills/nexhr-deslopify/scripts/audit-deslop.mjs --root c:\Programming\NEXHR

# Machine-readable JSON snapshot
node .agents/skills/nexhr-deslopify/scripts/audit-deslop.mjs --root c:\Programming\NEXHR --json

# CI / pre-merge gate (exits 1 if any P0 violation exists)
node .agents/skills/nexhr-deslopify/scripts/audit-deslop.mjs --root c:\Programming\NEXHR --strict
```

What `audit-deslop.mjs` checks:
- **Check 1 — Raw Color Leakage**: `#hex`, `rgb(`, `hsl(`, arbitrary Tailwind palette classes (`bg-purple-*`, `text-slate-*`, `bg-gray-*`, etc.) outside `globals.css`, `print-pages.ts`, `map/geofences.ts`.
- **Check 2 — Unstyled Primitive Bypass**: raw `<table`, `<select`, `<input` outside `src/components/ui/` and `src/components/workspace/`.
- **Check 3 — Client-Side Data Filtering/Sorting**: `.filter(`, `.sort(`, `.toLowerCase().includes(` in workspaces/panels/tabs (respects `// deslop-ignore-next-line: <reason>`).
- **Check 4 — Backend-to-Frontend Exposure Parity**: NestJS `@Controller` + HTTP decorators vs Orval generated hooks and UI/app usages.
- **Check 5 — Hardcoded Policy / Magic Constant Smells**: forbidden `22:00-06:00` night window, hardcoded FX fallbacks (`4050`/`4100`), `as any` / `: any`, `console.log`, `TODO`/`FIXME`.
- **Check 6 — AI UI & Prose Slop Tells**: `animate-pulse` on non-skeleton elements, decorative `cmd-K` pills, single-side `border-l-4` accent stripes on cards, forbidden `@ui-sdk/` imports.

### Step 2: Mechanical Gate (25% Weight)
Verify all deterministic checks pass:
- Layer boundaries (`pnpm run check:layers` in `nexhr-api`).
- Type checking, linting, and tests pass without test-cannot-fail assertions or swallowed failures.
- No orphaned exports, unused dependencies, circular imports, or duplicate logic blocks.
- No `// deslop-ignore-next-line:` without a concrete, verifiable reason.

### Step 3: Subjective & Architecture Gate (75% Weight)
Review the diff and affected modules across:
- **Elegance & Abstraction Fit**: Deep modules with narrow interfaces; no passthrough wrappers or wide-directory sprawl.
- **Contracts & Type Safety**: OpenAPI/Orval parity, explicit error shapes (RFC 9457 Problem Details), `decimal.js` for payroll/FX math.
- **UI Intentionality & Brand-Swap Test**: Strip Tier-1 reflex slop (glowing orbs, pill gradient CTAs, card-in-card nesting, all-caps eyebrows, hype copy like *seamlessly*/*supercharge*/*leverage*/*delve*, em-dash spam). Confirm the screen clearly belongs to NEXHR Cambodia HRIS.
- **Statutory & Security Integrity**: Tenant RLS enforced, WORM audit trail intact, zero unauthorized client overrides of statutory rules.

### Step 4: Delivery Gate Verdict
Record every applicable criterion as **`PASS`**, **`FAIL`**, **`N/A`**, or **`UNVERIFIED`** using the scorecard in [references/gates-and-checklists.md](references/gates-and-checklists.md).

- **SHIP BLOCKED** if **any `P0`** item is `FAIL` or **`3+ P1 (HIGH)`** items are `FAIL`.
- **Follow-up required** for `UNVERIFIED` checks before production promotion.

## Escape Hatch Convention

Only suppress a deterministic scanner line when genuinely intentional (e.g., filtering a small static UI enum):

```ts
// deslop-ignore-next-line: static 4-item locale switcher options, not an API dataset
const matchingLocales = LOCALES.filter((l) => l.code !== activeLocale);
```

Undocumented suppressions are treated as `P1` slop during review.
