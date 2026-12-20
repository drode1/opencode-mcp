# MCP Auth

Плагин Rune Desktop: плашка со счётчиком MCP текущей Location, окно со списком MCP и вход или выход по OAuth.

Плагин использует только публичный API Rune и HTTP API сервера. Своего RPC, запуска CLI и разбора терминального вывода нет. Токены не читаются и не хранятся: значения попытки входа живут в памяти до конца операции.

## Что делает

- Плашка над композером показывает `<N> mcp's` для текущей Location, до первого ответа и при ошибке - `? mcp's`.
- Клик открывает окно: имя MCP, статус транспорта, `Auth` до входа, `Unauth` и `Reauth` после входа, кнопка `Обновить`.
- Вход: `POST /api/integration/{id}/connect/oauth`, домен назначения и кнопка `Открыть браузер`. В режиме `auto` статус опрашивается раз в 500 мс, при `paste` доступна вставка redirect URL в скрытом поле.
- Выход: удаление единственного OAuth credential этой интеграции после подтверждения.
- Кнопка недоступна с причиной, если у MCP нет однозначной OAuth-связи: нет `integrationID`, интеграция общая для нескольких MCP, несколько методов или аккаунтов, не-OAuth метод, обязательная форма, отключённый MCP или неполные данные интеграции.

![Окно MCP Auth со списком серверов и кнопками управления входом](docs/screenshots/mcp-auth.png)

На снимке показаны тестовые серверы. Для «Документации» вход уже выполнен, для «Задач» доступна кнопка `Auth`. «Календарь» не отвечает, а «Архив» отключён.

## Установка

Зависимостей нет, сборка не нужна.

1. Скопируйте каталог плагина в каталог плагинов Rune:

   ```bash
   mkdir -p "$HOME/Library/Application Support/rune-opencode/plugins"
   cp -R "/Users/remezov/Documents/projects/personal-dev/omp/plugins/mcp-auth/plugins/mcp-auth" \
     "$HOME/Library/Application Support/rune-opencode/plugins/mcp-auth"
   ```

2. Включите плагин `MCP Auth` в Rune и откройте чат.
3. Проверьте плашку: число должно совпадать с `"/Applications/OpenCode Dev.app/Contents/Resources/opencode-cli" mcp list` в той же Location.

Разовая проверка без установки:

```bash
"/Applications/OpenCode Dev.app/Contents/MacOS/opencode-desktop" \
  --plugin-dir "/Users/remezov/Documents/projects/personal-dev/omp/plugins/mcp-auth/plugins/mcp-auth"
```

## Откат

1. Отключите плагин `MCP Auth` в Rune.
2. Удалите только его установленный каталог:

   ```bash
   rm -rf "$HOME/Library/Application Support/rune-opencode/plugins/mcp-auth"
   ```

Откат плагина не отменяет выход, который уже выполнен: удалённый credential не восстанавливается. Повторный вход выполняется кнопкой `Auth`.

## Тесты

```bash
cd "/Users/remezov/Documents/projects/personal-dev/omp/plugins/mcp-auth"
npm run check
```

`npm run check` запускает тесты и сверку версий. Тесты работают на фикстурах: подменяют `@opencode/plugin`, `@opencode/ui` и сервисы Rune, реальные запросы не отправляются, токены и credential value не используются.

## Файлы

- `plugins/mcp-auth/plugin.toml` - манифест, контракт `1.15`.
- `plugins/mcp-auth/init.js` - плашка, окно, вход и выход.
- `plugins/mcp-auth/locales/ru.json`, `locales/en.json` - тексты, одинаковый набор ключей.
- `test/mcp-auth.test.cjs` - тесты на `node:test`.

## Репозиторий и релизы

- Исходники: `https://github.com/drode1/opencode-mcp.git`
- CI: `.forgejo/workflows/ci.yml`. Job `validate` запускает `npm run check` и `git diff --check` на PR, ручном запуске и push в `main`.
- Job `release` на push в `main` поднимает patch-версию в `package.json`, `plugins/mcp-auth/plugin.toml` и `.version-bump.json`, отправляет коммит выпуска в `main` встроенным токеном runner, ставит тег `vX.Y.Z` и создаёт Forgejo Release.
- Для постоянной установки копируйте `plugins/mcp-auth` из checkout выпущенного тега `vX.Y.Z`. Bare-теги `0.1.0`-`0.1.7` остались от прежнего ряда, `v0.1.7` указывает на тот же коммит, что и `0.1.7`.
