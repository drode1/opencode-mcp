# MCP Auth

Плагин Rune Desktop `mcp-auth`: плашка со счётчиком MCP, список MCP и вход или выход по OAuth. Назначение, протокол и ограничения описаны в `docs/spec.md`, установка и откат - в `README.md`.

## Структура

- `plugins/mcp-auth/` - устанавливаемый каталог плагина: `plugin.toml` (контракт `1.15`), `init.js` (CommonJS, `defineWindow`), `locales/{ru,en}.json`.
- `test/mcp-auth.test.cjs` - тесты на `node:test`. Загружают `init.js` в `node:vm` с поддельными `@opencode/plugin`, `@opencode/ui` и сервисами Rune.
- `.deploy/` и `.forgejo/workflows/ci.yml` - общий эталон CI плагинов. Меняй их только вместе с эталоном, без локальных отличий.

## Правила кода

- Только публичный API Rune и HTTP API сервера: без своего RPC, запуска CLI, `Process` и постоянного `Store`.
- URL попытки, redirect URL, код и сырые ошибки не попадают в UI, логи, `Store` и файлы. Тесты проверяют это маркерами `SECRET-*`.
- Ключи `locales/ru.json` и `locales/en.json` совпадают. Новый текст добавляй в обе локали, неиспользуемые ключи удаляй.
- Runtime-зависимостей и сборки нет. Не добавляй `package-lock.json`, пока нет npm-зависимостей.

## Проверка и выпуск

- `npm run check` - тесты и сверка версий. Его же запускает job `validate`.
- Версию вручную не меняй. Job `release` на push в `main` поднимает patch-версию в `package.json`, `plugin.toml` и `.version-bump.json`, ставит тег `vX.Y.Z` и создаёт Forgejo Release. Bare-теги `0.1.x` - прежний ряд, их не трогай.
- Пиши запись в `CHANGELOG.md` для изменений, которые видит пользователь.
