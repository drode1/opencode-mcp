# MCP Auth

The OpenCode Desktop plugin `mcp-auth`: a badge with an MCP counter, a list of MCP servers, and OAuth sign-in and sign-out. The purpose, protocol, and limits are described in `docs/spec.md`, installation and rollback in `README.md`.

## Structure

- `plugins/mcp-auth/` - the installable plugin directory: `plugin.toml` (contract `1.23`), `init.tsx` (Psychoscript with TSX, `defineWindow`), `locales/{ru,en}.json`. OpenCode reads `.tsx` itself.
- `test/mcp-auth.test.cjs` - tests on `node:test`. They load `init.tsx` through `test/gui-module.mjs` in `node:vm` with fake `@opencode/plugin`, `@opencode/ui`, and OpenCode services.
- `.deploy/` and the `.github`/`.forgejo` workflows - release automation: the primary Forgejo repository sets the version, the tag, and the release, and the GitHub mirror publishes the release by tag. Change the shared template only together with the template, with no local differences.

## Code rules

- Use only the public OpenCode API and the server HTTP API: no own RPC, no CLI launch, no `Process`, and no persistent `Store`.
- The attempt URL, the redirect URL, the code, and raw errors never reach the UI, logs, `Store`, or files. The tests check this with `SECRET-*` markers.
- The keys of `locales/ru.json` and `locales/en.json` match. Add new text to both locales and delete unused keys.
- There are no runtime dependencies and no build. `devDependencies` holds only `typescript` and `@opencode/plugin` with the screen types.
- The screen passes the strict type check `npm run typecheck`. Psychoscript does not allow `enum`, `namespace`, `#private`, or constructor parameter properties: they are not erased.

## Checks and release

- `npm run check` - types, tests, and version comparison. The `validate` job runs the same command.
- The bare tags `0.1.x` are the previous series, do not touch them.
- Write a `CHANGELOG.md` entry for changes that the user sees.

### Release version policy

- Use Semantic Versioning. For every release, first determine the kind of change and record the bump rationale in the CHANGELOG, the commit, and the release notes.
- `PATCH` (`X.Y.Z+1`) - bug fixes and backward-compatible corrections. The Forgejo `release` job bumps the patch version itself on a push to `main`. GitHub publishes the release from the mirrored tag; do not push to it directly.
- `MINOR` (`X.Y+1.0`) - backward-compatible new features and additions. Before the push, deliberately bump the version with `.deploy/bump-version.sh X.Y.Z`.
- `MAJOR` (`X+1.0.0`) - breaking changes, incompatible migrations, a full redesign, and large features that the operator designated as major. Before the push, deliberately bump the version with `.deploy/bump-version.sh X.Y.Z`.
- Before every release, update the authoritative version manifests (`package.json`, `package-lock.json`, `plugins/mcp-auth/plugin.toml`, `.version-bump.json`) and the release metadata. The package, manifest, tag, and release versions must match; never overwrite a tag `vX.Y.Z`.
- State the selected bump and the reason in the release notes. Do not release a version without a justified bump.
- Documentation-only changes and internal test-only changes do not change the version and do not create a release: mark such a commit to `main` with `[skip ci]`, and run `npm run check` and `git diff --check` locally. If the repository explicitly requires otherwise, follow its rule.
- Do not change the version by hand outside the release procedure. After a change of the version or release metadata, run `npm run check` and `git diff --check`.
