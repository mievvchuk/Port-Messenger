# Port Messenger

Веб-месенджер з наскрізним шифруванням (протокол Signal), входом за номером телефону та 2FA.

## Структура

- `apps/server` — Fastify + WebSocket, Prisma (SQLite локально, PostgreSQL у production)
- `apps/web` — React + Vite, уся криптографія виконується в браузері
- `packages/shared` — спільні схеми API (zod)
- `docs/` — дизайн і план

## Запуск локально

Потрібен Node.js 22+.

```bash
npm run setup                       # встановлення залежностей
cp apps/server/.env.example apps/server/.env
npm run dev:server                  # http://localhost:3000
npm run dev:web                     # http://localhost:5173 (в іншому терміналі)
```

Коди з SMS та email у режимі розробки виводяться в консоль сервера.

## Перевірки

```bash
npm test
npm run typecheck
```

## Гілки (git flow)

`main` — релізи, `develop` — інтеграція, `feature/*` — фічі, `release/*`, `hotfix/*`.
