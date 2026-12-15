# Repository instructions

## Required Lefthook setup

- Use Lefthook as the default Git hook manager for this repository.
- Before other project work, install the dependencies needed by the hooks.
- From the repository root, run `bunx --no-install lefthook install`.
- Run `bunx --no-install lefthook validate` and `bunx --no-install lefthook check-install` successfully.
- Make sure that Git's effective hook directory contains executable Lefthook hooks, including every configured commit hook.
- If hooks are missing, outdated, disabled, or fail installation checks, refuse all other project work.
- While blocked, only perform the setup and diagnostics needed to install and verify the hooks.
- Never bypass hooks with `--no-verify`, `-n`, environment variables, or configuration changes.
- Let the hooks finish and fix failures before committing or pushing.

## Effect lint

- `bun run lint:effect` runs the type-aware Effect pass with `.oxlint-effect.json`. It must report zero findings, including warnings.
- The Effect pass also bans `throw` and `try` statements (`effect-native/no-throw` and `effect-native/no-try`, from the local Oxlint plugin `lint/effect-native.mjs`) and Promise chains with `.then`, `.catch` or `.finally` (`effect-native/no-promise-chain`). Fail with a `Schema.TaggedError`, use `Effect.try`, `Effect.tryPromise` or `Effect.ensuring`, and compose Effects. Allow an exception only where an outside API requires it, with a reason.

## React conventions

- Use PascalCase for React component names. Match the existing component filename convention.
- Use kebab-case for new hook and utility filenames, unless this repository documents another convention.
- Use stable domain identities as React keys. Do not use array indexes as keys.
- Use an existing `generateN` helper or stable placeholder IDs for fixed skeleton slots.
- Keep page structure, headings, navigation, labels, and independent content mounted while data loads.
- Show skeletons only for unresolved values, rows, and permission-dependent actions. Do not block a page on its slowest query.

## Tailwind spacing

- Use `gap-*` utilities for spacing between elements. Do not use `space-*` utilities.

## shadcn/ui

- For shadcn/ui work, use the `shadcn` skill and component documentation.
- Compose existing shadcn/ui components before writing custom primitives. Use `Field`, `InputGroup`, and `Item` where appropriate.
- Edit `components/ui` freely. Turn a repeated pattern into a variant or prop instead of a call-site restyle. Change an existing default only on purpose, and check its other consumers.

## UI lint policy

`@shadcn/lint` runs through Oxlint with the rules in `.oxlintrc.json`.

- Prefer component variants and props over `className` restyles. Components in `src/components/ui` accept no classes. Add a variant there when a page needs a different look.
- Do not use arbitrary variants such as `[&>li]:border-b` or the important modifier such as `gap-0!`. They hide a fight with the component's own classes. Fix the conflict instead.
- Use theme tokens from `src/index.css` instead of raw colors, inline styles, or arbitrary values such as `text-[10px]`. Add a token when a value repeats.
- Every lint exception needs a reason comment: a per-file override, a contract allowance, a `no-arbitrary-values` allow entry, or a disable comment.
- `bun run lint:ui-exceptions` fails when the exceptions grow. The counts in `scripts/check-ui-lint-exceptions.ts` may only go down.
- The same check counts arbitrary values and raw palette colors inside CSS `@apply`, which the lint rules cannot see.

## Design skills

- For visual design work, use `frontend-design`.

## Branding and product language

Before naming features or changing user-facing text and visuals, read the [SoulFire brand guidance](https://github.com/soulfiremc-com/brand).
Use its terminology, naming, writing, and visual identity guides.
Keep proposed renames separate from accepted guidance.
Preserve public identifiers until the owning repository approves a migration.
