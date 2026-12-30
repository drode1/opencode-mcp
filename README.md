# MCP Auth

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.

A OpenCode Desktop plugin (the OpenCode V2 desktop app): a badge with the number of MCP servers in the current Location, a window with the MCP list, and OAuth sign-in and sign-out.

The plugin uses only the public OpenCode API and the server HTTP API. A thin JavaScript adapter keeps host callbacks, HTTP requests and UI registration; Rust owns row resolution, URL validation and OAuth state transitions through a packaged line-oriented stdio sidecar. The plugin does not register a server RPC, start a CLI or parse terminal output. Tokens are never read or stored: sign-in values live in memory until the operation ends.

## What it does

- The badge above the composer shows the number of MCPs with `connected` status in the current Location. It shows `0 MCP` when none are connected, even if the list has other entries, `? MCP` before an answer or when the session is unavailable, and `! MCP` when the list cannot be read.
- The window still lists every MCP, including `disabled`, `failed`, `pending` and `needs_auth` entries.
- The count loads at startup and updates on session or Location changes and MCP, integration or credential events. These background refreshes do not open the window or start OAuth.
- Hover over the status icon or focus it with Tab for details. Signed-in servers offer `Unauth` and `Reauth`. Before sign-in or on error, use `Auth`. Use `Refresh` to reload the list.
- `Auth` and `Reauth` start OAuth for the selected MCP through `POST /api/integration/{id}/connect/oauth`, then open the validated HTTPS authorization URL. Until the authorization URL arrives, the dialog shows only that sign-in is starting and `Cancel`. After the URL is ready, it keeps `Open browser` and `Copy link` as manual fallbacks. In `auto` mode the status is polled every 500 ms; in `paste` mode you can paste the redirect URL into a hidden field.
- Sign-out deletes the only OAuth credential of that integration after you confirm.
- Only the server name appears when an MCP has no unambiguous OAuth link: no `integrationID`, an integration shared by several MCPs, several methods or accounts, a non-OAuth method, a required form, a disabled MCP or incomplete integration data.

## Install

No runtime dependencies or build are required for a release plugin archive. The archive contains Rust sidecars for macOS arm64/x64 and Linux arm64/x64; a source checkout does not contain generated binaries.

1. Get the `mcp-auth-opencode-plugin-vX.Y.Z.zip` asset from [Releases](https://github.com/drode1/opencode-mcp-auth/releases):

   ```bash
   curl -L -o mcp-auth.zip https://github.com/drode1/opencode-mcp-auth/releases/download/vX.Y.Z/mcp-auth-opencode-plugin-vX.Y.Z.zip
   unzip mcp-auth.zip
   ```

2. Copy it into the OpenCode plugins directory (macOS path shown):

   ```bash
   mkdir -p "$HOME/Library/Application Support/opencode/plugins"
   cp -R mcp-auth "$HOME/Library/Application Support/opencode/plugins/mcp-auth"
   ```

3. Enable `MCP Auth` in OpenCode and open a chat. The badge count should match the entries with `connected` status in `opencode-cli mcp list` for the same Location.

One-off check without installing, from the repository root:

```bash
opencode-desktop --plugin-dir "$PWD/plugins/mcp-auth"
```

## Rollback

Disable `MCP Auth` in OpenCode and delete its directory:

```bash
rm -rf "$HOME/Library/Application Support/opencode/plugins/mcp-auth"
```

Rolling back does not undo a sign-out you already did: the deleted credential is not restored. Use `Auth` to sign in again.

## Tests

```bash
npm run check
```

Runs the tests and the version check. Tests use fixtures that replace `@opencode/plugin`, `@opencode/ui` and OpenCode services; no real requests are sent and no tokens are used.

## Files

- `plugins/mcp-auth/plugin.toml`: manifest, contract `1.15`.
- `plugins/mcp-auth/init.js`: badge, window, sign-in and sign-out.
- `plugins/mcp-auth/sidecar.cjs`: thin stdio bridge to the Rust runtime.
- `dist/sidecar/<platform>/opencode-mcp-auth-sidecar`: packaged Rust runtime binaries.
- `plugins/mcp-auth/locales/ru.json`, `locales/en.json`: texts with the same key set.
- `test/mcp-auth.test.cjs`: tests on `node:test`.

## License

MIT, see [LICENSE](LICENSE).

## Screenshots

![MCP Auth server list and sign-in controls](docs/screenshots/mcp-auth.png)
