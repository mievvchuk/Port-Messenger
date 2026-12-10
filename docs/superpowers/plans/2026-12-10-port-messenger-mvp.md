# Port Messenger MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Веб-месенджер з входом за телефоном, 2FA (пароль + email відновлення) та наскрізним шифруванням 1-на-1 за протоколом Signal.

**Architecture:** npm-workspaces монорепо. `apps/server` — Fastify REST + один WebSocket-канал, Prisma 7 (SQLite через `@prisma/adapter-better-sqlite3`, у production — Postgres-адаптер). `apps/web` — React + Vite; уся криптографія в браузері (`@privacyresearch/libsignal-protocol-typescript`), ключі та історія — в IndexedDB. `packages/shared` — zod-схеми API, спільні для обох.

**Tech Stack:** Node 26, TypeScript 5.9, Fastify 5 (+ @fastify/cookie, @fastify/websocket, @fastify/rate-limit), Prisma 7.10, @node-rs/argon2, libphonenumber-js, zod 4, React 19, Vite, idb, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-port-messenger-mvp-design.md`

## Global Constraints

- Сервер ніколи не отримує plaintext повідомлень чи приватні ключі; конверти видаляються після підтвердження доставки.
- Коди (SMS/email): 6 цифр, у БД лише SHA-256 хеш, TTL 5 хв, максимум 5 спроб, далі код недійсний.
- Сесія: 32 випадкові байти base64url у cookie `sid` (httpOnly, SameSite=Strict, Secure у production); у БД — SHA-256 хеш.
- Пароль 2FA: Argon2id (`@node-rs/argon2`), мінімум 8 символів.
- Номер — E.164 через `libphonenumber-js`; невалідний → 400.
- Логи ніколи не містять кодів, паролів, конвертів — крім `ConsoleSmsProvider`/`ConsoleEmailProvider`, що активні лише коли `NODE_ENV !== "production"`.
- Git flow: гілка `feature/<name>` від `develop`; після задачі — `git merge --no-ff` у `develop`, `git push origin develop feature/<name>`.
- npm 11 блокує install-скрипти: після `npm install` виконати `npm install-scripts approve better-sqlite3 @prisma/engines` якщо щось не працює.

## Review Focus

- Повторний запит коду до закінчення ліміту → 429, а не новий код (rate limit на номер: 1 запит/60 с, 5/год). Тест у Task 2.
- Користувач з увімкненою 2FA пройшов SMS-код, але не пароль → жоден захищений ендпоінт не доступний. Тест у Task 5.
- Отримувач офлайн у момент відправки → конверт доставляється при наступному WS-підключенні. Тест у Task 3.
- One-time prekeys закінчились → bundle віддається без `preKey`, сесія все одно будується (лише signed prekey). Тест у Task 3.
- Співрозмовник перевстановив ключі (новий identity key) → клієнт показує попередження, а не падає з помилкою дешифрування. Тест у Task 4.

---

### Task 1: feature/project-setup — каркас монорепо

**Files:**
- Create: `package.json` (workspaces `apps/*`, `packages/*`; scripts `dev`, `test`, `typecheck`), `tsconfig.base.json`, `.gitignore`, `.editorconfig`, `README.md`
- Create: `packages/shared/src/index.ts`, `packages/shared/src/api.ts`
- Create: `apps/server/src/app.ts`, `apps/server/src/index.ts`, `apps/server/src/db.ts`, `apps/server/prisma/schema.prisma`, `apps/server/prisma.config.ts`, `apps/server/.env.example`
- Create: `apps/web/index.html`, `apps/web/vite.config.ts`, `apps/web/src/main.tsx`, `apps/web/src/App.tsx`
- Test: `apps/server/test/health.test.ts`

**Interfaces:**
- Produces: `buildApp(opts: { db: PrismaClient; sms: SmsProvider; email: EmailProvider }): Promise<FastifyInstance>` у `app.ts`; `createDb(url: string): PrismaClient` у `db.ts`; Vite проксує `/api` і `/ws` на `http://localhost:3000`.
- Prisma-моделі (усі одразу, щоб не мігрувати тричі): `User{id, phone @unique, displayName?, passwordHash?, recoveryEmail?, recoveryEmailVerified Boolean, createdAt}`, `Session{id, tokenHash @unique, userId, twoFactorPending Boolean, createdAt, expiresAt}`, `VerificationCode{id, target, purpose ("login"|"email_verify"|"password_reset"), codeHash, attempts Int, expiresAt}`, `IdentityKey{userId @id, registrationId Int, identityKey String, signedPreKeyId Int, signedPreKey String, signedPreKeySig String}`, `OneTimePreKey{id, userId, keyId Int, publicKey String; @@unique([userId,keyId])}`, `Envelope{id, senderId, recipientId, type Int, body String, createdAt}`. Ключі/тіла — base64.

- [ ] Створити гілку `feature/project-setup` від `develop`.
- [ ] Тест `GET /api/health` → 200 `{ ok: true }` через `app.inject`, з тестовою БД `file:./test.db` (`prisma db push` у vitest globalSetup).
- [ ] Запустити `npm test -w apps/server` — FAIL.
- [ ] Реалізувати каркас, `buildApp`, health-маршрут.
- [ ] `npm test` і `npm run typecheck` — PASS; `npm run dev` піднімає сервер :3000 і Vite :5173, сторінка показує «Port Messenger».
- [ ] Commit `chore: monorepo scaffold`, merge у `develop`, push.

### Task 2: feature/phone-auth — вхід за телефоном

**Files:**
- Create: `apps/server/src/auth/codes.ts`, `apps/server/src/auth/sessions.ts`, `apps/server/src/auth/routes.ts`, `apps/server/src/providers.ts`
- Create: `apps/web/src/auth/PhoneScreen.tsx`, `CodeScreen.tsx`, `NameScreen.tsx`, `apps/web/src/api.ts`
- Test: `apps/server/test/auth.test.ts`

**Interfaces:**
- Produces: `interface SmsProvider { send(phone: string, text: string): Promise<void> }`, `interface EmailProvider { send(to: string, subject: string, text: string): Promise<void> }`, console-реалізації та `FakeProvider` для тестів (зберігає останнє повідомлення).
- `issueCode(db, target, purpose): Promise<string>`, `verifyCode(db, target, purpose, code): Promise<boolean>` у `codes.ts`.
- `createSession(db, userId, twoFactorPending): Promise<string /*token*/>`, Fastify-декоратор `request.user` + preHandler `requireAuth` (відхиляє сесії з `twoFactorPending=true` кодом 401 `{error:"2fa_required"}`).
- REST: `POST /api/auth/request-code {phone}` → 204; `POST /api/auth/verify-code {phone, code}` → `{ status: "ok" | "2fa_required", isNew: boolean }` + cookie; `POST /api/auth/profile {displayName}`; `GET /api/me`; `POST /api/auth/logout`.

- [ ] Гілка `feature/phone-auth`.
- [ ] Тести: новий номер отримує код і створює користувача (`isNew: true`); невірний код → 400, після 5 невірних правильний теж відхиляється; прострочений код (підмінити `expiresAt`) → 400; невалідний номер `"123"` → 400; повторний `request-code` протягом 60 с → 429; `GET /api/me` без cookie → 401, з cookie → `{phone, displayName}`.
- [ ] Запустити — FAIL. Реалізувати. Запустити — PASS.
- [ ] Веб: екрани номер → код → ім'я (для нових) → заглушка «Чати»; сесія переживає перезавантаження сторінки.
- [ ] Commit, merge у `develop`, push.

### Task 3: feature/e2e-messaging (сервер) — ключі та релей конвертів

**Files:**
- Create: `apps/server/src/keys/routes.ts`, `apps/server/src/messages/relay.ts`, `apps/server/src/users/routes.ts`
- Test: `apps/server/test/keys.test.ts`, `apps/server/test/relay.test.ts`

**Interfaces:**
- REST: `PUT /api/keys {registrationId, identityKey, signedPreKey:{keyId, publicKey, signature}, preKeys:[{keyId, publicKey}]}` (замінює identity + signed, додає prekeys); `POST /api/keys/prekeys {preKeys}`; `GET /api/keys/count` → `{count}`; `GET /api/keys/bundle/:userId` → `{registrationId, identityKey, signedPreKey, preKey?}` і атомарно видаляє виданий one-time prekey; `GET /api/users/lookup?phone=` → `{id, displayName}` або 404.
- WS `/ws` (автентифікація cookie): клієнт → `{t:"send", to, type, body, clientId}`; сервер → відправнику `{t:"sent", clientId, id}`, отримувачу `{t:"msg", id, from, type, body, createdAt}`; клієнт → `{t:"ack", id}` → сервер видаляє Envelope. При підключенні сервер шле всі непідтверджені конверти.

- [ ] Гілка `feature/e2e-messaging`.
- [ ] Тести: bundle повертає prekey і зменшує count на 1; коли prekeys закінчились — bundle без `preKey`; `PUT /api/keys` з чужою сесією неможливий (лише власні ключі); lookup невідомого номера → 404; через два WS-клієнти — повідомлення доставляється онлайн, ack видаляє Envelope з БД; офлайн-отримувач отримує конверт після підключення; WS без cookie закривається з кодом 4401.
- [ ] FAIL → реалізувати → PASS. Commit.

### Task 4: feature/e2e-messaging (клієнт) — Signal-сесії та UI чатів

**Files:**
- Create: `apps/web/src/crypto/store.ts` (IndexedDB-реалізація `StorageType`), `apps/web/src/crypto/signal.ts`, `apps/web/src/crypto/localVault.ts`, `apps/web/src/chat/socket.ts`, `apps/web/src/chat/ChatList.tsx`, `apps/web/src/chat/ChatView.tsx`, `apps/web/src/chat/history.ts`
- Test: `apps/web/test/signal.test.ts` (Vitest + `fake-indexeddb`)

**Interfaces:**
- `ensureKeys(api): Promise<void>` — генерує identity/signed/100 prekeys, якщо їх нема в IndexedDB, вантажить публічні; довантажує 100 якщо `count < 20`.
- `encryptFor(userId: string, plaintext: string): Promise<{type: number; body: string /*base64*/}>` — будує сесію через `SessionBuilder.processPreKey(bundle)` якщо її нема; адреса `new SignalProtocolAddress(userId, 1)`.
- `decryptFrom(userId: string, type: number, body: string): Promise<string>` — type 3 → `decryptPreKeyWhisperMessage`, інакше `decryptWhisperMessage`.
- `isTrustedIdentity` повертає `true` і записує зміну ключа; `onIdentityChanged(cb)` для UI-попередження.
- `localVault`: AES-GCM ключ WebCrypto `extractable:false` у IndexedDB; `saveMessage/loadHistory(chatId)` шифрують записи.

- [ ] Тести (два незалежні store в одному процесі, мок api): Аліса шифрує → Боб дешифрує перше (type 3) і відповідь (type 1); 3 повідомлення поспіль в один бік дешифруються в порядку; Боб перевстановлює ключі → наступне повідомлення Аліси після нового bundle дешифрується, спрацьовує `onIdentityChanged`; `localVault` — збережене читається, а сирий запис у IndexedDB не містить plaintext.
- [ ] FAIL → реалізувати → PASS.
- [ ] UI: список чатів, «Новий чат» за номером, вікно чату, попередження про зміну ключа. Перевірити вручну у двох браузерних профілях: повідомлення доходять, у БД `Envelope.body` — нечитабельний base64, після ack таблиця порожня.
- [ ] Commit, merge `feature/e2e-messaging` у `develop`, push.

### Task 5: feature/two-factor-auth — пароль і email відновлення

**Files:**
- Create: `apps/server/src/auth/twoFactor.ts`, `apps/web/src/settings/SecuritySettings.tsx`, `apps/web/src/auth/PasswordScreen.tsx`, `apps/web/src/auth/ResetPasswordScreen.tsx`
- Test: `apps/server/test/twoFactor.test.ts`

**Interfaces:**
- REST (потребують `requireAuth`, крім позначених): `POST /api/2fa/email {email}` → код на email; `POST /api/2fa/enable {password, email, emailCode}`; `POST /api/2fa/disable {password}`; `POST /api/2fa/change-email {password, email, emailCode}`; *(pending-сесія)* `POST /api/2fa/verify {password}` → знімає `twoFactorPending`; *(pending-сесія)* `POST /api/2fa/reset/request` → код на recoveryEmail, відповідь `{emailHint: "m***@icloud.com"}`; *(pending-сесія)* `POST /api/2fa/reset/confirm {code, newPassword}` → новий хеш, сесія повна.
- `verify-code` з Task 2 повертає `status:"2fa_required"` коли `passwordHash != null`.

- [ ] Гілка `feature/two-factor-auth`.
- [ ] Тести: enable з невірним emailCode → 400; пароль 7 символів → 400; після enable новий логін дає `2fa_required`, `GET /api/me` → 401 `2fa_required`; невірний пароль 5 разів → 429; правильний пароль → `/api/me` 200; reset через email-код встановлює новий пароль і старий більше не працює; disable без правильного пароля → 403; `passwordHash` починається з `$argon2id$`.
- [ ] FAIL → реалізувати → PASS.
- [ ] UI: екран пароля після коду, «Забули пароль?», налаштування безпеки.
- [ ] Commit, merge у `develop`, push.

### Task 6: release/0.1.0

- [ ] `release/0.1.0` від `develop`; версія `0.1.0` у кореневому `package.json`; README з інструкцією запуску.
- [ ] Повний `npm test` + `npm run typecheck` — PASS.
- [ ] Merge у `main` (`--no-ff`), тег `v0.1.0`, merge назад у `develop`, push `main develop release/0.1.0 --tags`.
