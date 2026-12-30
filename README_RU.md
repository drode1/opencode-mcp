# MCP Auth

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими.

Плагин OpenCode Desktop: плашка со счётчиком MCP текущей Location, окно со списком MCP и вход или выход по OAuth.

Плагин использует только публичный API OpenCode и HTTP API сервера. Тонкий JavaScript-адаптер отвечает за callbacks хоста, HTTP-запросы и регистрацию UI; Rust выполняет разрешение строк, проверку URL и переходы OAuth-состояний через упакованный построчный sidecar по stdio. Серверный RPC не регистрируется, CLI не запускается и вывод терминала не разбирается. Токены не читаются и не хранятся: значения попытки входа живут в памяти до конца операции.

## Что делает

- Плашка над композером считает MCP со статусом `connected` в текущей Location. Если подключённых нет, она показывает `0 MCP`, даже когда в списке есть другие серверы. До первого ответа или при недоступной сессии показывается `? MCP`, при ошибке чтения — `! MCP`.
- В окне остаются все MCP, в том числе со статусами `disabled`, `failed`, `pending` и `needs_auth`.
- Счётчик загружается при старте и обновляется при смене сессии или Location, а также по событиям MCP, интеграций и учётных данных. Фоновое обновление не открывает окно и не запускает OAuth.
- Значок рядом с именем показывает статус OAuth. Наведите курсор или нажмите Tab для подсказки. После входа доступны `Unauth` и `Reauth`, при ошибке или до входа — `Auth`. Кнопка «Обновить» перечитывает список.
- `Auth` и `Reauth` запускают OAuth для выбранного MCP через `POST /api/integration/{id}/connect/oauth`, затем открывают проверенный HTTPS-адрес авторизации. Пока ссылка авторизации ещё не пришла, диалог показывает только запуск входа и `Отмена`. После появления ссылки остаются кнопки `Открыть браузер` и `Скопировать ссылку` для ручного перехода. В режиме `auto` статус опрашивается раз в 500 мс, при `paste` доступна вставка redirect URL в скрытом поле.
- Выход: удаление единственного OAuth credential этой интеграции после подтверждения.
- Видно только имя сервера, если у MCP нет однозначной OAuth-связи: нет `integrationID`, интеграция общая для нескольких MCP, несколько методов или аккаунтов, не-OAuth метод, обязательная форма, отключённый MCP или неполные данные интеграции.

## Установка

Для архива плагина из выпуска runtime-зависимости и сборка не нужны. Архив содержит Rust sidecar для macOS arm64/x64 и Linux arm64/x64; в checkout исходников сгенерированных бинарников нет.

1. Возьмите архив `mcp-auth-opencode-plugin-vX.Y.Z.zip` в [Releases](https://github.com/drode1/opencode-mcp-auth/releases):

   ```bash
   curl -L -o mcp-auth.zip https://github.com/drode1/opencode-mcp-auth/releases/download/vX.Y.Z/mcp-auth-opencode-plugin-vX.Y.Z.zip
   unzip mcp-auth.zip
   ```

2. Скопируйте его в каталог плагинов OpenCode (путь для macOS):

   ```bash
   mkdir -p "$HOME/Library/Application Support/opencode/plugins"
   cp -R mcp-auth "$HOME/Library/Application Support/opencode/plugins/mcp-auth"
   ```

3. Включите плагин `MCP Auth` в OpenCode и откройте чат. Счётчик должен совпадать с числом строк `connected` в `opencode-cli mcp list` той же Location.

Разовая проверка без установки, из корня репозитория:

```bash
opencode-desktop --plugin-dir "$PWD/plugins/mcp-auth"
```

## Откат

Отключите плагин `MCP Auth` в OpenCode и удалите его каталог:

```bash
rm -rf "$HOME/Library/Application Support/opencode/plugins/mcp-auth"
```

Откат не отменяет уже выполненный выход: удалённый credential не восстанавливается. Повторный вход выполняется кнопкой `Auth`.

## Тесты

```bash
npm run check
```

Запускает тесты и сверку версий. Тесты работают на фикстурах: подменяют `@opencode/plugin`, `@opencode/ui` и сервисы OpenCode, реальные запросы не отправляются, токены не используются.

## Лицензия

MIT, см. [LICENSE](LICENSE).

## Скриншоты

![Окно MCP Auth со списком серверов и кнопками управления входом](docs/screenshots/mcp-auth.png)
