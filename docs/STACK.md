# Стек и окружение разработки

[Документация](README.md) · [План](ROADMAP.md) · [Архитектура](ARCHITECTURE.md)

## Pult Desktop

[Pult Desktop](../desktop/README.md) запускает CLI через Tokio и разбирает JSONL в Rust. Tauri передаёт события ответа, комментарии, операции с файлами и токены в React по каналу конкретного запроса.

| Слой | Выбор | Задача и граница ответственности |
| --- | --- | --- |
| Приложение | Tauri 2 | Окно, меню, системные события, сборка для Windows, macOS и Fedora |
| Ядро | Rust | Проверка доступа, процессы провайдеров, отмена, обработка ошибок и транзакции |
| Интерфейс | React + TypeScript в строгом режиме | Экраны проектов, чата и аккаунтов, типизированные запросы и состояния |
| Сборка интерфейса | Vite | Локальная разработка и статический клиент для пакета Tauri |
| Оформление | Tailwind CSS и CSS-переменные | Темы, размеры и состояния общих компонентов |
| Состояние окна | Zustand | Выбор проекта, фильтры, временный текст и открытые диалоги |
| Связь с ядром | Команды Tauri и каналы данных | Команды с проверяемыми параметрами, поток только для конкретного окна и операции |
| Хранилище | SQLite с миграциями под управлением Rust | Долговременное состояние, ключи привязок и согласованное обновление данных |
| Сборки | GitHub Actions | Windows, macOS и проверка RPM в Fedora без личных логинов |

Установленное приложение использует WebView и ядро Rust. Для сборки интерфейса нужен Node.js. Установленные CLI, программы из команд проекта и локальные модели имеют собственные зависимости. Сервер браузерного прототипа для Desktop не нужен.

### Установленные компоненты

[Cargo.toml](../desktop/src-tauri/Cargo.toml) задаёт Tauri 2, serde, rusqlite со встроенным SQLite и поддержкой резервного копирования, uuid и chrono. Выбор каталога использует `rfd`. Работу с файлами относительно открытого каталога обеспечивает `cap-std`. Зависимости зафиксированы в [Cargo.lock](../desktop/src-tauri/Cargo.lock).

[package.json](../desktop/package.json) задаёт React, строгий TypeScript, Vite, Tailwind CSS, Zustand, Lucide, Vitest и React Testing Library. Разметку обрабатывают `react-markdown` и `remark-gfm`. При появлении формул подключаются `remark-math`, `rehype-katex` и KaTeX с локальными шрифтами. [package-lock.json](../desktop/package-lock.json) используется с `npm ci`.

### Запуск из корня репозитория

Установите Node.js 22.13+ из ветки 22, стабильный Rust и [системные зависимости Tauri](https://v2.tauri.app/start/prerequisites/). Дополнительные требования для локальной сборки Windows x64 — Python 3 и доступный в терминале `python`.

```sh
npm ci --prefix desktop
npm run dev --prefix desktop
```

| Команда из корня | Результат |
| --- | --- |
| `npm test` | Тесты прототипа и плана сборок |
| `npm test --prefix desktop` | Vitest и React Testing Library |
| `npm run check --prefix desktop` | Проверка TypeScript |
| `npm run build:web --prefix desktop` | TypeScript и Vite, без нативного приложения |
| `npm run build --prefix desktop` | Нативная сборка Tauri без установщика |
| `npm run build` | Полный локальный прогон Windows x64 и установщик NSIS |
| `npm start` | Браузерный прототип |

[Команды Rust и пакеты для каждой ОС](../desktop/README.md#быстрый-старт) · [Проверки](TESTING.md) · [Сборки Windows, macOS и Fedora](../desktop/README.md#сборки)

## Чат этапа 0

В репозитории есть работающий прототип на JavaScript. Источники требований — [package.json](../package.json), [поиск CLI](../src/process.mjs) и [адаптеры](../src/cli.mjs). Для этого прототипа Rust, React и Tauri не требуются.

| Компонент | Сейчас | Для чего используется |
| --- | --- | --- |
| Запуск | Node.js от 22.13, npm, ES-модули | Локальный процесс, доступ к стандартным модулям Node |
| Интерфейс | HTML, CSS, JavaScript | Браузер, диалоги, текстовые потоки, черновики вкладки |
| Обмен | `node:http`, JSON, NDJSON | Команды пользователя и события текущего запроса |
| Процессы | `node:child_process` и `node:readline` | Запуск CLI с заданным окружением, разбор построчных сообщений |
| Данные | `node:sqlite`, `DatabaseSync`, режим WAL | Проекты, профили, ходы и привязки сессий |
| Модели | Codex CLI, Claude Code или Ollama | Подключение через CLI или локальный HTTP API Ollama |
| Тесты | `node:test`, `node:assert/strict` | Проверка правил и локального HTTP без запросов к моделям |

**Быстрый старт из чистой копии**

```sh
git clone https://github.com/mote4ka/Pult.git
cd Pult
node --version
npm test
npm start
```

Сторонних npm-зависимостей у прототипа нет. Для локального диалога можно [подключить Ollama](PROTOTYPE-GUIDE.md#первый-диалог-без-api-ключа). Для облачного диалога установите [Codex CLI](https://developers.openai.com/codex/cli/) или [Claude Code](https://code.claude.com/docs/en/setup) и выполните [вход](PROTOTYPE-GUIDE.md#первый-диалог). На машине без CLI можно запускать модульные тесты. Предупреждение Node об экспериментальном статусе SQLite встречалось на версии 22.20.

Команды для проверки установленного клиента можно выполнять отдельно.

```sh
codex --version
claude --version
```

Если на компьютере несколько установок, проверьте, какой исполняемый файл находится первым. В PowerShell используйте `Get-Command codex,claude -All`, на macOS — `type -a codex claude`. На Windows прототип ищет исполняемый файл, в том числе внутри пакета npm. Доступность только оболочки `.ps1` или `.cmd` ещё не подтверждает, что будет найден сам клиент.

### Параметры запуска

| Параметр | Поведение |
| --- | --- |
| `npm start` | Старт сервера с открытием браузера |
| `node src/server.mjs` | Старт без открытия вкладки |
| `PULT_PORT` | Порт на `127.0.0.1`, по умолчанию `43177` |
| `PULT_DATA_DIR` | Абсолютный путь к локальному каталогу данных |
| `Pult.cmd` и `sh Pult.command` | Оболочки запуска для Windows и macOS |

Для разработки можно отделить историю от основной установки. Укажите свободный порт и каталог в отдельном терминале.

**Windows, PowerShell**

```powershell
$env:PULT_DATA_DIR = Join-Path $env:LOCALAPPDATA 'Pult-dev'
$env:PULT_PORT = '43178'
npm start
```

**macOS, Terminal**

```sh
PULT_DATA_DIR="$HOME/Library/Application Support/Pult-dev" PULT_PORT=43178 npm start
```

Новый каталог меняет расположение базы Pult и дополнительных профилей. **Стандартные профили всё ещё используют настоящие входы CLI.** При открытии страницы запускается проверка статуса. Для полностью автономной проверки используйте `npm test`. Два сервера не должны работать с одной базой.
