# MCP Auth

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.
>
> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими.

[English](#english) · [Русский](#русский)

## English

A Rune Desktop plugin (the OpenCode V2 desktop app): a badge with the number of MCP servers in the current Location, a window with the MCP list, and OAuth sign-in and sign-out.

The plugin uses only the public Rune API and the server HTTP API. It has no RPC of its own, does not start a CLI and does not parse terminal output. Tokens are never read or stored: sign-in values live in memory until the operation ends.

### What it does

- The badge above the composer shows `<N> mcp's` for the current Location, and `? mcp's` before the first answer or on error.
- A click opens a window: MCP name, transport status, `Auth` before sign-in, `Unauth` and `Reauth` after it, and a `Refresh` button.
- Sign-in calls `POST /api/integration/{id}/connect/oauth`, shows the target domain and an `Open browser` button. In `auto` mode the status is polled every 500 ms; in `paste` mode you can paste the redirect URL into a hidden field.
- Sign-out deletes the only OAuth credential of that integration after you confirm.
- The button is disabled, with the reason, when an MCP has no unambiguous OAuth link: no `integrationID`, an integration shared by several MCPs, several methods or accounts, a non-OAuth method, a required form, a disabled MCP or incomplete integration data.

### Install

No dependencies, no build.

1. Get the plugin directory of a release, either the `mcp-auth-rune-plugin-vX.Y.Z.zip` asset from [Releases](https://github.com/drode1/opencode-mcp/releases) or a checkout of the tag:

   ```bash
   git clone --branch vX.Y.Z --depth 1 https://github.com/drode1/opencode-mcp.git
   ```

2. Copy it into the Rune plugins directory (macOS path shown):

   ```bash
   mkdir -p "$HOME/Library/Application Support/rune-opencode/plugins"
   cp -R opencode-mcp/plugins/mcp-auth "$HOME/Library/Application Support/rune-opencode/plugins/mcp-auth"
   ```

3. Enable `MCP Auth` in Rune and open a chat. The number on the badge should match `opencode-cli mcp list` in the same Location.

One-off check without installing, from the repository root:

```bash
opencode-desktop --plugin-dir "$PWD/plugins/mcp-auth"
```

### Rollback

Disable `MCP Auth` in Rune and delete its directory:

```bash
rm -rf "$HOME/Library/Application Support/rune-opencode/plugins/mcp-auth"
```

Rolling back does not undo a sign-out you already did: the deleted credential is not restored. Use `Auth` to sign in again.

### Tests

```bash
npm run check
```

Runs the tests and the version check. Tests use fixtures that replace `@opencode/plugin`, `@opencode/ui` and Rune services; no real requests are sent and no tokens are used.

### Files

- `plugins/mcp-auth/plugin.toml`: manifest, contract `1.15`.
- `plugins/mcp-auth/init.js`: badge, window, sign-in and sign-out.
- `plugins/mcp-auth/locales/ru.json`, `locales/en.json`: texts with the same key set.
- `test/mcp-auth.test.cjs`: tests on `node:test`.

### License

MIT, see [LICENSE](LICENSE).

## Русский

Плагин Rune Desktop: плашка со счётчиком MCP текущей Location, окно со списком MCP и вход или выход по OAuth.

Плагин использует только публичный API Rune и HTTP API сервера. Своего RPC, запуска CLI и разбора терминального вывода нет. Токены не читаются и не хранятся: значения попытки входа живут в памяти до конца операции.

### Что делает

- Плашка над композером показывает `<N> mcp's` для текущей Location, до первого ответа и при ошибке `? mcp's`.
- Клик открывает окно: имя MCP, статус транспорта, `Auth` до входа, `Unauth` и `Reauth` после входа, кнопка `Обновить`.
- Вход: `POST /api/integration/{id}/connect/oauth`, домен назначения и кнопка `Открыть браузер`. В режиме `auto` статус опрашивается раз в 500 мс, при `paste` доступна вставка redirect URL в скрытом поле.
- Выход: удаление единственного OAuth credential этой интеграции после подтверждения.
- Кнопка недоступна с причиной, если у MCP нет однозначной OAuth-связи: нет `integrationID`, интеграция общая для нескольких MCP, несколько методов или аккаунтов, не-OAuth метод, обязательная форма, отключённый MCP или неполные данные интеграции.

### Установка

Зависимостей нет, сборка не нужна.

1. Возьмите каталог плагина из выпуска: архив `mcp-auth-rune-plugin-vX.Y.Z.zip` в [Releases](https://github.com/drode1/opencode-mcp/releases) или checkout тега:

   ```bash
   git clone --branch vX.Y.Z --depth 1 https://github.com/drode1/opencode-mcp.git
   ```

2. Скопируйте его в каталог плагинов Rune (путь для macOS):

   ```bash
   mkdir -p "$HOME/Library/Application Support/rune-opencode/plugins"
   cp -R opencode-mcp/plugins/mcp-auth "$HOME/Library/Application Support/rune-opencode/plugins/mcp-auth"
   ```

3. Включите плагин `MCP Auth` в Rune и откройте чат. Число на плашке должно совпадать с `opencode-cli mcp list` в той же Location.

Разовая проверка без установки, из корня репозитория:

```bash
opencode-desktop --plugin-dir "$PWD/plugins/mcp-auth"
```

### Откат

Отключите плагин `MCP Auth` в Rune и удалите его каталог:

```bash
rm -rf "$HOME/Library/Application Support/rune-opencode/plugins/mcp-auth"
```

Откат не отменяет уже выполненный выход: удалённый credential не восстанавливается. Повторный вход выполняется кнопкой `Auth`.

### Тесты

```bash
npm run check
```

Запускает тесты и сверку версий. Тесты работают на фикстурах: подменяют `@opencode/plugin`, `@opencode/ui` и сервисы Rune, реальные запросы не отправляются, токены не используются.

### Лицензия

MIT, см. [LICENSE](LICENSE).

## Screenshots / Скриншоты

![Окно MCP Auth со списком серверов и кнопками управления входом](docs/screenshots/mcp-auth.png)
