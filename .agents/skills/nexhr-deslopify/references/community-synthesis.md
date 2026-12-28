# Community Research Synthesis (`nexhr-deslopify`)

Distilled rule mapping from verified community anti-slop, architecture, and design-system sources. Zero third-party scripts or packages are imported or installed.

## 1. Scoring, Loop & Structural Health — `peteromallet/desloppify`
- **Weighting model**: `25%` Mechanical (File health, Code quality, Duplication, Test health, Security) + `75%` Subjective 12-dimension review.
- **12 Subjective Dimensions**:
  1. High-level elegance
  2. Mid-level elegance
  3. Low-level elegance
  4. Contracts
  5. Type safety
  6. Design coherence
  7. Abstraction fit
  8. Logic clarity
  9. Structure & navigation
  10. Error consistency
  11. Naming quality
  12. AI-generated debt
- **Core detectors**: `orphaned`, `passthrough`, `unused`, `gods`, `dupes`, `global_mutable_config`, `layer_violation`, `private_imports`, `responsibility_cohesion`, `cycles`, `security`.
- **Operating loop**: `scan -> status -> next -> review -> triage -> fix -> resolve -> rescan`.

## 2. Deterministic + Narrow Confirmation — `agent-sh/deslop`
Run fast deterministic regex/AST checks first, then perform a narrow human/agent confirmation pass to eliminate false positives.
- **Tracked rules**:
  - `stale-mention` (docs/comments referencing deleted code or old routes)
  - `no-caller` (dead exports, unused hooks, unexposed backend endpoints)
  - `unread-setting` (config keys written but never consumed)
  - `dropped-rule` (validation or invariant silently removed in refactor)
  - `test-cannot-fail` (assertions that always evaluate true)
  - `test-swallows-failure` (`try/catch` hiding assertion or runtime errors)
  - `review-provenance` (unexplained overrides or silent suppressions)
  - `missing-companion` (route without Orval hook, DTO without validator, UI control without i18n key)
  - `duplicate-code` (copy-pasted logic blocks or parallel helpers)

## 3. Diff-Against-Main Hygiene — `cursor/plugins/deslop` & `brianlovin/agent-config/deslop`
- Audit `git diff main` before shipping:
  - Remove chatty comments narrating obvious code lines.
  - Remove abnormal defensive `try/catch` blocks on trusted internal paths.
  - Remove `as any` / `: any` type-safety escapes.
  - Flatten deep nesting with early returns and guard clauses.

## 4. UI & Copy Anti-Slop — `kmaida/deslop-skills` (`deslop-ui`, `deslop-writing`)
- **Intentionality Test**: Every visual element, border, animation, and label must serve a real user task. If removing it loses no clarity or utility, delete it.
- **Tier-1 Reflex Slop Bans** (reject by default):
  - Single-side accent stripes (`border-l-4` / `border-l-2` colored bars on cards)
  - Pulsing "Live" indicator dots (`animate-pulse` on non-skeleton elements)
  - All-caps letter-spaced eyebrow labels above every heading
  - Nested card-in-card borders (border soup)
  - Glowing gradient background orbs / aurora blobs
  - Decorative fake `Cmd+K` / `Ctrl+K` pills that do nothing
  - Pill-shaped gradient CTA buttons
  - Unmodified library default styling (raw un-themed shadcn/HTML)
- **Tier-2 "Earn It" Checks**: Badges, dividers, icons, tooltips, and motion must prove concrete value in dense enterprise workflows.
- **Copy Bans**:
  - Em-dash (`—`) clause spam in microcopy/UI strings
  - Hype verbs and filler: *seamlessly*, *supercharge*, *leverage*, *delve*, *unlock*, *empower*, *next-gen*

## 5. Hard Gates & Delivery Verdict — `miqdadbadjuber/anti-slop` & `vanszs/antislopui`
- **Hard Gate rules**:
  - `R-03`: Mobile tap targets `>=44px` and zero horizontal overflow at narrow viewports.
  - `R-17`: Zero unverified statistics, fabricated metrics, or placeholder KPI numbers.
  - `R-24`: Zero dead navigation links, stub tabs, or no-op buttons.
  - `R-25`: WCAG AA contrast (`>=4.5:1` normal text, `>=3:1` large text / non-text UI components).
- **Brand-Swap Test**: If replacing the logo and name makes the UI indistinguishable from a generic SaaS template, redesign it for NEXHR's operational HRIS identity.
- **Delivery Gate statuses**: `PASS` / `FAIL` / `N/A` / `UNVERIFIED`.
  - **Blocking rule**: Any `P0` failure OR `3+ HIGH (P1)` failures blocks shipping.

## 6. Deep Modules & Deletion-First Audit — `deterministic-machines/deslop-please` & `MrZoyo/deslop-GPT`
- Prefer **deep modules with narrow interfaces**.
- Flag smells:
  - `field-leak`: exposing raw DB columns / internal metadata past service boundaries.
  - `wide-directory`: fragmented micro-files with shallow indirection.
  - `clock/sleep in tests`: brittle timing-based tests instead of deterministic fakes/clocks.
- **Deletion-first audit**: actively delete duplicate test bloat, verification theater (asserting mocks return what they were told to return), and redundant fallback bloat.

## 7. Token Architecture & Aesthetic Verification — `wshobson/agents/tailwind-design-system`, `nextlevelbuilder/ui-ux-pro-max-skill`, `leonxlnx/taste-skill`, `pbakaus/impeccable`
- **3-Layer Token Hierarchy**: `Primitive -> Semantic -> Component` mapped cleanly via Tailwind v4 `@theme`.
- Use CVA (class-variance-authority) variants rather than ad-hoc conditional class strings.
- Require explicit aesthetic direction and visual verification (light + dark + Khmer script rendering) before calling UI work done.

## 8. Microsoft Fluent 2 / WinUI 3 Shell Discipline
- **3-Layer Mica Alt Shell**: Base layer (frame/nav rail), Commanding layer (tab strip / omnibox / toolbar), Content layer (elevated workspace canvas).
- **Elevation + 1px Contour Scale**: Distinguish depth with subtle surface shifts and 1px hairline contours—never heavy box shadows or card-in-card borders.
- **Radii Scale**: `8px` (surfaces/cards/dialogs), `4px` (controls/inputs/tabs), `0px` (full-bleed tables/split panes).
- **TabView Interaction**: Show close button cleanly on pointer hover/active tab (`OnPointerOver` pattern) and support keyboard shortcuts (`Ctrl+K` omnibox, tab switching/closing).
- **NavigationView Breakpoints**:
  - `>=1008px`: Expanded nav rail (`240px` or collapsible)
  - `641px–1007px`: Compact icon rail (`56px`)
  - `<=640px`: Mobile bottom navigation + tab switcher sheet
