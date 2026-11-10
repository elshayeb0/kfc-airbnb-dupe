> Historical foundation artifact. It preserves the design/execution context at the time, including proposals and earlier instructions; it is not current project authority. Use [architecture](../../ARCHITECTURE.md), [decisions](../../DECISIONS.md), [contributing](../../CONTRIBUTING.md) and the current domain references for new work.

# Supported toolchain migration plan

**Authority:** Ziad approved the supported-version recommendation, then explicitly reserved testing for himself. Update files only; do not run lint, builds, tests or browser checks, and do not publish an unverified replacement baseline.

**Goal:** Pin Node 24.22.2/npm 11.21.2, TypeScript 6.0.3, ESLint 10.14.0 and compatible direct lint plugins. Keep NestJS/Next.js/application dependencies at the reviewed stable versions. Target MongoDB 8.0.38 for disposable tests; Atlas version remains subject to its selected tier.

- Update root/workspace manifests, .nvmrc and the lockfile without peer-forcing flags or global tool changes.
- Replace deprecated Node10 TypeScript resolution with module Node20 and moduleResolution Node16; retain CommonJS package semantics, decorators and explicit Node types. Node20 mode models the runtime's synchronous require(ESM) support for NestJS's ESM packages; Node16 module mode incorrectly rejects those imports.
- Replace the Next aggregate ESLint preset with direct Next/Hooks/TypeScript/JavaScript rules. Record that former React/JSX accessibility preset rules are absent; do not claim identical rule coverage.
- Align CI npm invocations, reference documentation and test MongoDB binary selection with the new pins.
- Record material AI assistance. Use Ziad's supplied verification for clean install, lint, builds and integration/browser tests; observe CI after publication.

No application business behavior, cloud provisioning, global runtime installation or teammate issue changes are in scope.

**File-change status:** Manifests, lockfile, compiler/lint configuration, CI references and setup documentation are updated locally. Ziad installed the updated dependencies successfully. A subsequent audit identified minimatch in ESLint's dependency chain. He approved scoped minimatch 11.0.6 overrides for ESLint/config-array and explicit denials for Scarf/MongoDB install scripts. Those overrides cross upstream major ranges. Ziad supplied a subsequent successful clean install with zero audit findings, full checks including both type checks/lints/builds and 12 passing integration scenarios, and the complete passing Chromium smoke. The assistant did not execute these application checks. Atlas remains unverified.
