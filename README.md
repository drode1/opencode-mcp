# MCP Auth for OpenCode

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.

An OpenCode Desktop plugin (the OpenCode V2 desktop app): a badge with the number of MCP servers in the current Location, a window with the MCP list, and OAuth sign-in and sign-out.

The plugin uses only the public OpenCode API and the server HTTP API. It has no RPC of its own, does not start a CLI and does not parse terminal output. Tokens are never read or stored: sign-in values live in memory until the operation ends.

## Requirements

- **OpenCode Desktop 2.6.7 or newer** (GUI contract 1.23). There is no server part.
- **Development:** Node.js and npm.

## What it does

- The badge above the composer shows the number of MCPs with `connected` status in the current Location. It shows `0 MCP` when none are connected, even if the list has other entries, `? MCP` before an answer or when the session is unavailable, and `! MCP` when the list cannot be read.
- The window still lists every MCP, including `disabled`, `failed`, `pending` and `needs_auth` entries.
- The count loads at startup and updates on session or Location changes and MCP, integration or credential events. These background refreshes do not open the window or start OAuth.
- Hover over the status icon or focus it with Tab for details. Signed-in servers offer `Unauth` and `Reauth`. Before sign-in or on error, use `Auth`. Use `Refresh` to reload the list.
- `Auth` and `Reauth` start OAuth for the selected MCP through `POST /api/integration/{id}/connect/oauth`, then open the validated HTTPS authorization URL. Until the authorization URL arrives, the dialog shows only that sign-in is starting and `Cancel`. After the URL is ready, it keeps `Open browser` and `Copy link` as manual fallbacks. In `auto` mode the status is polled every 500 ms; in `paste` mode you can paste the redirect URL into a hidden field. `Cancel`, closing the dialog or the window, and five minutes without an answer end the attempt.
- Sign-out deletes the only OAuth credential of that integration after you confirm.
- Only the server name appears when an MCP has no unambiguous OAuth link: no `integrationID`, an integration shared by several MCPs, several methods or accounts, a non-OAuth method, a required form, a disabled MCP or incomplete integration data.

## Install

No runtime dependencies, no build. Install a versioned release tag over SSH with the OpenCode CLI:

```bash
opencode plugin add 'git+ssh://git@github.com/drode1/opencode-mcp-auth.git#v1.1.0'
```

The same entry can be placed in the global `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "git+ssh://git@github.com/drode1/opencode-mcp-auth.git#v1.1.0"
  ]
}
```

The `#vX.Y.Z` ref pins an existing release tag. OpenCode fetches the package with your GitHub SSH key; use only this `git+ssh` URL, without HTTPS, a manual repository clone or a local plugin directory. Check the configured plugin with `opencode plugin list`, open a chat, and compare the badge count with the `connected` entries in `opencode-cli mcp list` for the same Location.

## Rollback

Roll back to an earlier release tag over SSH:

```bash
opencode plugin remove 'git+ssh://git@github.com/drode1/opencode-mcp-auth.git#v1.1.0'
opencode plugin add 'git+ssh://git@github.com/drode1/opencode-mcp-auth.git#v1.0.14'
```

Alternatively change the `#vX.Y.Z` ref in the `plugins` entry to the earlier version and reload OpenCode. To remove the plugin completely, run `opencode plugin remove` with the configured `git+ssh` specifier instead of deleting files by hand.

Rolling back does not undo a sign-out you already did: the deleted credential is not restored. Use `Auth` to sign in again.

## Tests

```bash
npm run check
```

Runs the type check, the tests and the version check. Run `npm ci` once before it. Tests use fixtures that replace `@opencode/plugin`, `@opencode/ui` and OpenCode services; no real requests are sent and no tokens are used.

## Files

- `plugins/mcp-auth/plugin.toml`: manifest with the version and the GUI contract.
- `plugins/mcp-auth/init.tsx`: badge, window, sign-in and sign-out.
- `plugins/mcp-auth/locales/ru.json`, `locales/en.json`: texts with the same key set.
- `test/mcp-auth.test.cjs`: tests on `node:test`.

## License

MIT, see [LICENSE](LICENSE).

## Screenshots

![MCP Auth server list and sign-in controls](docs/screenshots/mcp-auth.png)
