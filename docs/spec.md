# MCP Auth для Rune Desktop

**Архитектура: один Rune UI-плагин.** Список предоставляет MCP API, вход выполняет Integration API, выход удаляет credential через Credential API. Именно так работает CLI. Собственный RPC, запуск CLI и разбор терминального вывода не нужны.

## Основания и границы проверки

- Проверен `/Applications/OpenCode (Rune).app/Contents/Resources/opencode-cli`, версия `0.0.0-dev-1421`. В текущей Location живые `GET /api/mcp` и `GET /api/integration` вернули 200, структура `{location,data:[...]}`. В MCP был один `context7`: `connected`, без `integrationID`. `mcp list` показал то же. Следовательно, `connected` не доказывает OAuth. `gitlab-mcp` в этой Location не наблюдался. Мутации на реальном аккаунте не проверялись.
- Help: `mcp list`, `mcp auth [<name>]`, `mcp logout <name>`. Нет `--json` или флага для redirect URL. Общие флаги включают `--server`, `--standalone`, `--log-level`, `--print-logs`. По [исходникам команд](https://github.com/anomalyco/opencode/tree/v2.3.2/packages/cli/src/commands/handlers/mcp) и [обработчику OAuth](https://github.com/anomalyco/opencode/blob/v2.3.2/packages/cli/src/commands/handlers/auth/login.ts) CLI печатает URL, опрашивает статус, открывает браузер при интерактивных stdin и stdout и допускает вставку redirect при `paste` и TTY. Pipe не равноценен терминалу.
- [Эталон time-extension](/Users/remezov/Documents/projects/personal-dev/omp/plugins/time-extension/plugins/time-extension/init.js): `defineWindow`, `AddComposerPill`, `AddDialog`, `Server.RequestAsync`, `Sessions`, `Dialog`, `System`, `Store`, `I18n`. Его `node_modules/@opencode/{plugin,client}` версии 2.4.4 содержат серверный SDK и HTTP-клиент. Одноимённый оконный модуль предоставляет Rune. [Контракт Rune](https://github.com/anomalyco/opencode-rune/blob/dev/crates/opencode-plugin-spec/docs/api.md) содержит `Process.Spawn/RunAsync`, `System.OpenExternal/CopyText`, `Dialog.PromptAsync({secret:true,...})` и HTTP DELETE. Процесс технически возможен, но добавляет зависимость от TTY и выбора правильного сервера.
- Методы, пути и тела ниже сверены с `@opencode/client/dist/chunks/contract-d9s8wkgw.js` эталона. В группе `mcp` нет auth/logout; экспериментальные connect/disconnect меняют соединение, не OAuth. [Документация V2](https://opencode.ai/docs/), [индекс](https://opencode.ai/docs/llms.txt), [плагины](https://opencode.ai/docs/build/plugins/) и [RPC](https://opencode.ai/docs/build/plugins/rpc/): серверный пакет может экспортировать `./server` и выполнять `ctx.rpc.register(definition,handlers)` в `Plugin.define({id,setup})`. Маршрут `POST /api/rpc/:rpcID/:method` есть в бинаре. Здесь RPC id и методы не регистрируются: посредник дублировал бы публичный API.

## Плашка и список

`AddComposerPill({id:"servers",show,run})` отображает число MCP со статусом `connected` в текущей Location: `N = count(mcp.status.status === "connected")`. Если подключённых нет, показывать `0 MCP`, даже когда список не пуст. До первого ответа или при недоступной сессии — `? MCP`, при ошибке чтения — `! MCP`. Окно продолжает показывать все MCP, включая `disabled`, `failed`, `pending` и `needs_auth`. Счётчик начинает загрузку при показе плашки, обновляется при смене сессии или Location и по MCP, integration и credential events, не открывая окно и не запуская OAuth. Клик: `Dialog.Open("servers",{sessionId})`. Для OAuth рядом с именем показан значок со всплывающей подсказкой при наведении или фокусе. Предусмотреть пустое состояние и кнопку «Обновить».

`session = Sessions.Get(sessionId)`, `scope = {server:session.serverId,directory:session.directory}`. Использовать `Server.RequestAsync(method,path,body,scope)`, каждый сегмент ID через `Server.EncodeUri`. Проверять `response.ok`, читать `response.json.data`. Кэш в памяти по `(server,directory)`. Перечитывать при открытии, смене сессии или Location, ручном обновлении, MCP/integration/credential events и завершении действия. События объединять в один refresh; событие во время GET вызывает один завершающий refresh, а не параллельный запрос. Запросы используют зафиксированный scope, запоздалый ответ не меняет другой scope. После ответа вызвать `pill.Refresh()` и `dialog.Refresh()`.

Сопоставить `GET /api/mcp` и `GET /api/integration` строго по `mcp.integrationID === integration.id`, не по имени. Перед изменением перечитать MCP и `GET /api/integration/{id}`. Матрица действий:

| Условие | Кнопка |
| --- | --- |
| Нет связи с OAuth, неоднозначная интеграция, обязательная форма, отключённый MCP или неполная схема credentials | Только имя сервера. |
| Единственный OAuth-метод и пустой список connections | `Auth`. |
| Единственный OAuth credential и статус `connected` | `Unauth` с подтверждением и `Reauth` с повторным входом. Не выходить перед повторным входом. |
| Ошибка, ожидание входа или неизвестный статус транспорта при однозначном OAuth | Только `Auth`, даже при наличии credential. Причина ошибки в подсказке без исходного текста ответа. |
| Ошибка чтения списков | Показать ошибку и доступную кнопку «Обновить». Не выполнять действия по устаревшим строкам. |

Все кнопки диалога имеют штатный размер regular (`normal` в Rune). При чтении списка «Обновить» показывает loading, при запуске и ожидании OAuth loading показывает кнопка входа выбранной строки. Отмена и открытие браузера остаются доступны. Повторное нажатие не создаёт вторую операцию.

Новое имя репозитория Forgejo: `opencode-mcp`. ID установленного плагина остаётся `mcp-auth`.

## Протокол входа и выхода

`Auth` и `Reauth` начинают OAuth для выбранной строки через Integration API. Перед запросом перечитать MCP и интеграции, затем проверить имя, `integrationID`, единственный OAuth-метод и доступное действие. Не открывать общий MCP picker. После проверки URL автоматически передать его в `System.OpenExternal(url)`; оставить кнопку для повторного открытия и явное копирование.

Пусть `O = /api/integration/{integrationID}/connect/oauth`. Зафиксировать scope и интеграцию, заблокировать повторное нажатие на строку.

1. `POST O {methodID}` (при замене передать прежний `label`). Ответ 200: `data.{attemptID,url,mode,paste,...}`. Отклонить неожиданные схемы и режимы. Сразу передать проверенный HTTPS URL в `System.OpenExternal(url)`, показать домен назначения и оставить кнопки повторного открытия и явного копирования через `System.CopyText(url)`. Не копировать автоматически.
2. В режиме `auto` опрашивать `GET O/{attemptID}` раз в 500 мс, без перекрытия запросов. Пока `pending` и `paste===true`, предложить «Вставить redirect URL»: `Dialog.PromptAsync({title,secret:true})`, затем `POST O/{attemptID}/complete {code:<полный redirect URL>}`. В режиме `code` передать туда введённый код. Не переходить по redirect URL. После 204 очистить ввод и сверить статус. Если callback опередил вставку, проверить статус до сообщения об ошибке.
3. `complete`: перечитать списки. При повторном входе использовать прежний label и перечитать серверное состояние. Если сервер вернул несколько аккаунтов, показать неоднозначность. Не удалять credential автоматически. `failed` и `expired`: прекратить опрос, сохранить предыдущий вход. Отмена, закрытие диалога или лимит 5 минут: остановить таймер, выполнить best-effort `DELETE O/{attemptID}` (204) только для своей попытки. При потере сети не запускать новый POST автоматически.
4. `Unauth`: подтвердить имя MCP и сообщить, что выход действует для других чатов этого сервера OpenCode. Перепроверить соответствие MCP, интеграции и единственного OAuth credential. `DELETE /api/credential/{credentialID}` → 204 без тела. Удаление **не ограничено каталогом**. Перечитать оба списка и проверить исчезновение ID, обновить строку без перезапуска. При гонке или потерянном ответе перечитать, не повторять DELETE вслепую. Локальный выход не гарантирует отзыв токена у провайдера.

Не читать хранилища токенов. URL попытки, redirect, код и сырые ошибки не писать в чат, `Store`, файлы, telemetry или console. Держать значения в памяти только до завершения операции. Ошибку свести к локализованной категории и HTTP-статусу. При отсутствии маршрута не переключать другие MCP и не запускать CLI.

## Файлы, установка и откат

- `plugins/mcp-auth/plugin.toml`: `id = "mcp-auth"`, `name = "MCP Auth"`, `version`, `contract = "1.15"`, `description`. Нет `[[stores]]`. `plugins/mcp-auth/package.json`: `{"type":"commonjs"}`. `init.js`: `module.exports = require("@opencode/plugin").defineWindow(...)`, UI через `require("@opencode/ui")`. `locales/ru.json` и `locales/en.json` с одинаковыми ключами. Кнопки `Auth`, `Unauth` и формат счётчика сохранять в обеих локалях.
- Корневой `package.json`: `private`, `type: commonjs`, скрипты `test` (`node --test`), `version:check`, `version:bump` и `check`. Без `./server`, `./gui-experimental`, runtime-зависимостей и сборки. `.deploy` эталона управляет версиями и тегами `vX.Y.Z`, не установкой Rune. Равенство версий пакета и манифеста проверяет `npm run version:check`.
- Разовый запуск: `"/Applications/OpenCode Dev.app/Contents/MacOS/opencode-desktop" --plugin-dir "/Users/remezov/Documents/projects/personal-dev/omp/plugins/mcp-auth/plugins/mcp-auth"`. Постоянная установка: скопировать содержимое `plugins/mcp-auth/` в `~/Library/Application Support/rune-opencode/plugins/mcp-auth/`, подтвердить включение в Rune. Pin в `opencode.json` не нужен. Откат: отключить плагин и убрать только его установленный каталог. Это не отменяет logout.

## Приёмка и решения оператора

- `test/mcp-auth.test.cjs`: загрузить CommonJS с поддельными сервисами Rune. Проверить ru/en, счётчик только `connected` при полном списке статусов, 0/1/N, неизвестное значение и отдельную ошибку, автоматические обновления при старте и смене сессии/Location, включая другую сессию той же Location. Проверить MCP/integration/credential events без открытия окна, объединение событий, гонку в полёте и что Auth ждёт последний refresh и не отправляет POST для исчезнувшего MCP. Также проверить отсутствие лишних запросов, scope, закрытие окна и обновление после действия. HTTP-адаптер проверяется на фикстурах: методы, тела, кодирование ID, 204, ручную вставку, отмену, лимит попытки, повторный вход и выход. Проверить отсутствие секретных маркеров в выводе.
- В Rune сравнить плашку с `"/Applications/OpenCode Dev.app/Contents/Resources/opencode-cli" mcp list` в той же Location. Для `gitlab-mcp` оператор выбирает сервер, каталог и аккаунт, допускающий выход. Проверить callback, отдельным заходом ручную вставку при `paste:true`, выход, восстановление входа и сохранность соседних строк. Не прикладывать URL или коды. Отсутствие `gitlab-mcp` означает непроверенный сценарий.
- Оператор решает, нужны ли выбор из нескольких аккаунтов, обязательные формы OAuth и HTTP для доверенного локального IdP. До решения такие случаи недоступны. При расхождении dev-бинаря с проверенной схемой сначала проверить установленную пару на тестовой интеграции, не включать процессный обход.

**Минимальный первый релиз.** Плашка, список и OAuth для однозначной интеграции в текущем чате, браузерный вход с ручным завершением, подтверждаемый выход и обновление без перезапуска. Несколько аккаунтов, формы провайдеров, RPC, CLI/PTY, автодеплой и публикация пакета отложены.
