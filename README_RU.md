# MCP Auth

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими.

Плагин Rune Desktop: плашка со счётчиком MCP текущей Location, окно со списком MCP и вход или выход по OAuth.

Плагин использует только публичный API Rune и HTTP API сервера. Своего RPC, запуска CLI и разбора терминального вывода нет. Токены не читаются и не хранятся: значения попытки входа живут в памяти до конца операции.

## Что делает

- Плашка над композером показывает `<N> MCP` для текущей Location, до первого ответа и при ошибке `? MCP`.
- Значок рядом с именем показывает статус OAuth. Наведите курсор или нажмите Tab для подсказки. После входа доступны `Unauth` и `Reauth`, при ошибке или до входа — `Auth`. Кнопка «Обновить» перечитывает список.
- `Auth` открывает штатный список MCP в OpenCode. Нажмите `Sign in` у нужного сервера. Rune не позволяет плагину выбрать сервер заранее.
- `Reauth` и резервный вход при недоступной штатной команде: `POST /api/integration/{id}/connect/oauth`, домен назначения и кнопка `Открыть браузер`. В режиме `auto` статус опрашивается раз в 500 мс, при `paste` доступна вставка redirect URL в скрытом поле.
- Выход: удаление единственного OAuth credential этой интеграции после подтверждения.
- Видно только имя сервера, если у MCP нет однозначной OAuth-связи: нет `integrationID`, интеграция общая для нескольких MCP, несколько методов или аккаунтов, не-OAuth метод, обязательная форма, отключённый MCP или неполные данные интеграции.

## Установка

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

## Откат

Отключите плагин `MCP Auth` в Rune и удалите его каталог:

```bash
rm -rf "$HOME/Library/Application Support/rune-opencode/plugins/mcp-auth"
```

Откат не отменяет уже выполненный выход: удалённый credential не восстанавливается. Повторный вход выполняется кнопкой `Auth`.

## Тесты

```bash
npm run check
```

Запускает тесты и сверку версий. Тесты работают на фикстурах: подменяют `@opencode/plugin`, `@opencode/ui` и сервисы Rune, реальные запросы не отправляются, токены не используются.

## Лицензия

MIT, см. [LICENSE](LICENSE).

## Скриншоты

![Окно MCP Auth со списком серверов и кнопками управления входом](docs/screenshots/mcp-auth.png)
