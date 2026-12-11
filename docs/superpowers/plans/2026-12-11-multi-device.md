# Кілька пристроїв — план реалізації

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** До 5 пристроїв на акаунт, кожен зі своїм ключем, із підписаним списком пристроїв, підключенням через звірку 6 цифр і перенесенням історії.

**Architecture:** Сервер зберігає пристрої, їхні ключі й останній підписаний список і доставляє конверти конкретному пристрою (`userId` + `deviceId`). Клієнт підписує й перевіряє списки (XEdDSA ключем особистості), шифрує копію для кожного пристрою кожного адресата і для власних інших пристроїв. Якщо набір пристроїв у пачці не збігається з актуальним, сервер відхиляє елементи цього адресата (`stale_devices`), клієнт перечитує підписаний список і повторює.

**Tech Stack:** Fastify 5, Prisma 7 + SQLite (`prisma db push`, без міграцій), WebSocket; React 19, Vite, `@privacyresearch/libsignal-protocol-typescript` (`Curve` для підписів), IndexedDB, Vitest + fake-indexeddb.

**Spec:** `docs/superpowers/specs/2026-12-11-multi-device-design.md`

## Global Constraints

- `MAX_DEVICES = 5`.
- Підпис списку: XEdDSA (`calculateSignature` / `verifySignature` з libsignal `Curve`) над `canonicalDeviceList(list)`.
- Сервер приймає новий список лише якщо `version == поточна + 1` (перший — `version == 1`), інакше `409 version_conflict`.
- SAS: `sha256(identityKey ‖ nonceN ‖ nonceO)`, перші 4 байти як uint32 big-endian `mod 1_000_000`, показ як «123 456». Зобов'язання: `sha256(identityKey ‖ nonceN)`. Нонси — 32 випадкові байти, base64.
- Запит на підключення живе 10 хвилин.
- Пачка `send_batch`: до 256 елементів; ліміт 1000 конвертів і 30 кадрів на пристрій-відправника за 10 с.
- Шматок історії: до 40 000 символів JSON.
- Вміст повідомлень (усередині шифрування): додаються `{v:1,k:"sent",to,inner}` і `{v:1,k:"history",part,total,data}`.
- Тексти інтерфейсу українською, без тире «—», без емодзі (правила Hallmark, `sloplint` має бути 0 FAIL).
- Сервер ніколи не бачить відкритого тексту, ключів особистості в приватному вигляді чи історії.
- Git flow: гілка `feature/multi-device` від `develop`, коміти з `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Користувач сам тримає запущені `npm run dev:server` і `npm run dev:web`. Після зміни `schema.prisma` попросити його перезапустити сервер (`db push` виконується при старті).

## Review Focus

1. **Наявний акаунт v0.2.0** (ключі є, `deviceId` у клієнта нема, списку нема): після оновлення стає пристроєм 1, публікує список v1 і продовжує листуватися з тими, хто ще не оновився. Тест у Task 2 (міграція) і Task 8 (клієнт без `deviceId`).
2. **Два пристрої одночасно публікують список** (підключення + відключення): один отримує 409, перечитує й повторює, жоден пристрій не губиться. Тест у Task 3.
3. **Повідомлення, що прийшли під час перенесення історії:** не перезаписуються і не дублюються. Тест у Task 10.
4. **Підміна ключа сервером під час підключення:** SAS різниться, а розкритий ключ не збігається із зобов'язанням. Тест у Task 7.
5. **Відключений пристрій:** більше не отримує конвертів, його сесії закриті, а відправники отримують `stale_devices` і перестають шифрувати для нього. Тест у Task 3 і Task 5.

---

### Task 1: Спільні контракти

**Files:**
- Modify: `packages/shared/src/api.ts`
- Test: `apps/web/test/contracts.test.ts`

**Interfaces:**
- Produces:
  - `MAX_DEVICES = 5`, `MAX_BATCH = 256`.
  - `DeviceEntry = { deviceId: number; identityKey: string; name: string; addedAt: number }` (zod: `name` 1..64).
  - `DeviceList = { userId: string; version: number; devices: DeviceEntry[] }` (1..MAX_DEVICES пристроїв, `deviceId` унікальні).
  - `SignedDeviceList = { list: DeviceList; signerDeviceId: number; signature: string }`.
  - `canonicalDeviceList(l: DeviceList): string` — JSON з порядком ключів `userId, version, devices`, у пристроях `deviceId, identityKey, name, addedAt`, пристрої відсортовані за `deviceId`.
  - `KeysUpload` + `name: string` (1..64); `KeysUploadResponse = { deviceId: number; active: boolean }`.
  - `DeviceBundle = Bundle & { deviceId: number }`.
  - `DeviceMe = { deviceId: number | null; active: boolean; otherActive: number }`.
  - `DeviceInfo = { deviceId: number; name: string; identityKey: string; createdAt: string; lastSeenAt: string | null; active: boolean }`.
  - `LinkRequestBody = { commitment: string }`; `LinkNonceBody = { nonceO: string }`; `LinkRevealBody = { identityKey: string; nonceN: string }`.
  - `LinkStatus = { id: string; state: "waiting" | "nonce" | "revealed" | "done" | "rejected" | "expired"; nonceO?: string }`.
  - `ClientFrame`: `send` отримує `device: number` (лише для скидання сесії); `send_batch.items[]` = `{ to, device, type, body }`, до `MAX_BATCH`.
  - `ServerFrame`: `msg` отримує `fromDevice: number`; `BatchResult` отримує `device` і помилку `stale_devices`; нові кадри `{t:"link_request", id, deviceId, name, commitment}`, `{t:"link_reveal", id, identityKey, nonceN}`, `{t:"devices_changed"}`.

- [ ] **Step 1: Write the failing test** `apps/web/test/contracts.test.ts`:
  - `canonicalDeviceList` дає однаковий рядок для списків з різним порядком пристроїв і різним порядком ключів в об'єктах.
  - `DeviceList.parse` відхиляє 6 пристроїв і дублікати `deviceId`.
  - `ClientFrame.parse` приймає `send_batch` з 256 елементами і відхиляє 257.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run test/contracts.test.ts` — Expected: FAIL (`canonicalDeviceList` не експортується).
- [ ] **Step 3: Implement** у `packages/shared/src/api.ts`.
- [ ] **Step 4: Run** той самий тест — Expected: PASS. `npm run typecheck` у корені падатиме в server/web через нові поля — це нормально, виправляється в Task 3 і 8; не комітити, доки Task 1 не пройде свій тест.
- [ ] **Step 5: Commit** `feat(shared): device list and multi-device frame contracts`.

### Task 2: Схема БД і міграція наявних акаунтів

**Files:**
- Modify: `apps/server/prisma/schema.prisma`
- Create: `apps/server/src/devices/migrate.ts`
- Modify: `apps/server/src/app.ts` (виклик міграції в `buildApp`)
- Test: `apps/server/test/devices.test.ts`

**Interfaces:**
- Produces:
  - `model Device { id String @id @default(cuid()); userId; deviceId Int; name String; registrationId Int; identityKey String; signedPreKeyId Int; signedPreKey String; signedPreKeySig String; active Boolean @default(false); removedAt DateTime?; createdAt DateTime @default(now()); lastSeenAt DateTime?; @@unique([userId, deviceId]) }`.
  - `model DeviceList { userId String @id; version Int; signed String }` (`signed` = JSON `SignedDeviceList`).
  - `model LinkRequest { id; userId; deviceId Int; commitment String; nonceO String?; identityKey String?; nonceN String?; state String @default("waiting"); expiresAt DateTime }`.
  - `OneTimePreKey.deviceId Int @default(1)`, унікальність `@@unique([userId, deviceId, keyId])`.
  - `Envelope.recipientDeviceId Int @default(1)`, `Envelope.senderDeviceId Int @default(1)`, індекс `@@index([recipientId, recipientDeviceId])`.
  - `Session.deviceId Int?`.
  - `IdentityKey` лишається (лише як джерело для міграції).
  - `migrateLegacyDevices(db: Db): Promise<number>` — для кожного `IdentityKey` без `Device` створює `Device { deviceId: 1, active: true, name: "Перший пристрій" }` з тими самими ключами і ставить `deviceId = 1` всім сесіям цього користувача, де він `null`. Повертає кількість перенесених. Ідемпотентна.

- [ ] **Step 1: Write the failing test** `devices.test.ts › legacy accounts become device 1`: створити `User` + `IdentityKey` + `Session` напряму через `db`, викликати `migrateLegacyDevices(db)` двічі → перший раз 1, другий 0; `Device` з `deviceId 1`, `active true`, той самий `identityKey`; `session.deviceId === 1`.
- [ ] **Step 2: Run** `cd apps/server && npx vitest run test/devices.test.ts` — Expected: FAIL (модуль не існує).
- [ ] **Step 3: Implement** схему і `migrateLegacyDevices`; у `buildApp` викликати її один раз перед реєстрацією маршрутів.
- [ ] **Step 4: Run** тест — Expected: PASS. Потім увесь `npx vitest run` сервера — наявні тести мають проходити (схема додаткова, `@default(1)`).
- [ ] **Step 5: Commit** `feat(server): device tables and migration of single-device accounts`.

### Task 3: Ключі й списки пристроїв на сервері

**Files:**
- Modify: `apps/server/src/keys/routes.ts`
- Create: `apps/server/src/devices/routes.ts` (зареєструвати в `app.ts`)
- Modify: `apps/server/src/auth/sessions.ts` (`SessionInfo.deviceId`, `requireDevice`)
- Modify: `apps/server/src/messages/hub.ts`
- Test: `apps/server/test/devices.test.ts`, оновити `apps/server/test/keys.test.ts`

**Interfaces:**
- Consumes: Task 1 типи, Task 2 моделі.
- Produces:
  - `SessionInfo.deviceId: number | null`; `requireDevice(db)` — як `requireAuth`, плюс сесія має `deviceId`, а `Device` активний і не видалений; інакше `403 device_not_linked`.
  - `PUT /api/keys` (requireAuth): якщо в сесії ще нема `deviceId` — створює `Device` з наступним `deviceId` (max серед усіх, включно з видаленими, +1), прив'язує сесію. Якщо є — оновлює ключі цього пристрою. `active = true`, якщо в акаунта немає інших активних пристроїв. Відповідь `200 KeysUploadResponse`. Видаляє стару логіку «новий ключ виганяє інші сесії».
  - `POST /api/keys/prekeys`, `GET /api/keys/count` — по пристрою сесії.
  - `GET /api/keys/bundle/:userId/:deviceId` (requireDevice) → `DeviceBundle`, споживає один одноразовий prekey цього пристрою; `404`, якщо пристрій неактивний.
  - `GET /api/devices/me` (requireAuth) → `DeviceMe`.
  - `GET /api/devices` (requireDevice) → `DeviceInfo[]` власних не видалених пристроїв.
  - `GET /api/devices/list/:userId` (requireDevice) → `SignedDeviceList | null`.
  - `PUT /api/devices/list` (requireDevice) з `SignedDeviceList`: `list.userId` = свій; `version` CAS; кожен пристрій у списку існує, не видалений і `identityKey` збігається з `Device`; `signerDeviceId` = пристрій сесії; ≤ `MAX_DEVICES`. Пристрої зі списку стають активними, активні поза списком — видаленими (`removedAt`, `active=false`; видалити їхні сесії, prekeys і конверти; закрити сокети). Пуш `{t:"devices_changed"}` усім власним сокетам. Помилки: `409 version_conflict`, `400 unknown_device`, `400 too_many_devices`.
  - `SocketHub.add(userId, deviceId, sessionId, ws)`, `pushDevice(userId, deviceId, frame)`, `pushUser(userId, frame)`, `closeSessions(ids)`.

- [ ] **Step 1: Write the failing tests** у `devices.test.ts` (хелпер `deviceKeys(n)` дає унікальний `identityKey` на пристрій; два логіни на один номер = два пристрої):
  - `first device is active, second waits` — перший `PUT /api/keys` → `{deviceId:1, active:true}`, другий логін того ж номера → `{deviceId:2, active:false}`, `GET /api/devices/me` для другого → `{deviceId:2, active:false, otherActive:1}`.
  - `inactive device cannot fetch bundles` → `403 device_not_linked`.
  - `publishing a list activates listed devices` — пристрій 1 кладе список v1 з `[1]`, потім v2 з `[1,2]` → `GET /api/devices/me` для 2 дає `active:true`.
  - `stale version is rejected` — ще раз v2 → `409 version_conflict`.
  - `list with wrong identity key is rejected` → `400 unknown_device`.
  - `removing a device deletes its prekeys, envelopes and sessions` — v3 з `[1]` → пристрій 2: `GET /api/me` дає 401.
  - `sixth device is rejected` → `400 too_many_devices`.
  - `bundle per device consumes that device's prekey only`.
- [ ] **Step 2: Run** `npx vitest run test/devices.test.ts` — Expected: FAIL (маршрути не існують).
- [ ] **Step 3: Implement** маршрути, `requireDevice`, зміни хабу. Оновити `keys.test.ts`: старий `GET /api/keys/bundle/:userId` прибрати, тести переписати на `/:userId/:deviceId`; тест «re-uploading keys signs out other sessions» замінити на «re-uploading keys updates this device only».
- [ ] **Step 4: Run** увесь `npx vitest run` сервера — Expected: PASS (relay-тести можуть падати до Task 4: якщо так, позначити їх і виправити в Task 4, не комітити червоний набір без ruling у журналі).
- [ ] **Step 5: Commit** `feat(server): per-device keys and signed device lists`.

### Task 4: Підключення нового пристрою (сервер)

**Files:**
- Modify: `apps/server/src/devices/routes.ts`
- Test: `apps/server/test/link.test.ts`

**Interfaces:**
- Consumes: Task 3 (`requireDevice`, хаб, `PUT /api/devices/list`).
- Produces:
  - `POST /api/devices/link` (requireAuth, пристрій сесії існує й неактивний) з `LinkRequestBody` → `{ id }`; пуш `link_request` усім активним пристроям акаунта. Один живий запит на пристрій (новий замінює старий).
  - `POST /api/devices/link/:id/nonce` (requireDevice, той самий акаунт) з `LinkNonceBody` → 204; `state = "nonce"`.
  - `POST /api/devices/link/:id/reveal` (сесія пристрою запиту) з `LinkRevealBody` → 204; `400 bad_state`, якщо стан не `nonce`; `state = "revealed"`; пуш `link_reveal` активним пристроям.
  - `POST /api/devices/link/:id/reject` (requireDevice) → 204; `state = "rejected"`.
  - `GET /api/devices/link/:id` (сесія пристрою запиту) → `LinkStatus`; після `expiresAt` — `expired`; коли пристрій запиту став активним — `done`.
  - `POST /api/devices/reset` (requireAuth, 2FA пройдена, пристрій сесії неактивний): усі інші пристрої акаунта видаляються (як при відключенні), цей стає активним, `DeviceList` акаунта видаляється (клієнт публікує новий v1 сам). Ліміт: 3 на годину на акаунт.

- [ ] **Step 1: Write the failing tests** `link.test.ts`:
  - `full link handshake` — пристрій 2 створює запит → активний пристрій 1 отримує `link_request` по WS з `commitment`; 1 шле `nonce`; 2 бачить `state:"nonce", nonceO`; 2 шле `reveal`; 1 отримує `link_reveal`; 1 публікує список з 2 → `GET /api/devices/link/:id` для 2 дає `done`.
  - `reveal before nonce is rejected` → `400 bad_state`.
  - `another account cannot answer the request` → 404.
  - `expired request reports expired` (виставити `expiresAt` у минуле через `db`).
  - `reset removes other devices and activates this one`, і старий пристрій отримує 401 на `/api/me`.
- [ ] **Step 2: Run** `npx vitest run test/link.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** увесь набір сервера — Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): device linking handshake and account reset`.

### Task 5: Доставка по пристроях

**Files:**
- Modify: `apps/server/src/messages/relay.ts`
- Test: оновити `apps/server/test/relay.test.ts`, `apps/server/test/batch.test.ts`, `apps/server/test/security.test.ts`

**Interfaces:**
- Consumes: Task 1 кадри, Task 3 хаб і `requireDevice`-логіка.
- Produces:
  - WebSocket лише для сесії з активним пристроєм; інакше `close(4409, "device_not_linked")`. Сокет додається в хаб з `deviceId`; при підключенні — лише конверти цього пристрою; оновлює `Device.lastSeenAt`.
  - `send_batch`: елементи групуються за `to`. Для кожного `to` множина `device` має дорівнювати множині активних пристроїв адресата (для `to == я` — без мого пристрою). Інакше всі елементи цього `to` отримують `error: "stale_devices"` і не зберігаються. Порожня множина активних пристроїв → `unknown_recipient`.
  - `send` (скидання сесії) — до одного `device`, без перевірки множини.
  - `ack` видаляє лише конверти свого пристрою.
  - Кадр `msg` містить `fromDevice`.
  - Ліміти: ключ лімітів — `userId:deviceId`; 30 кадрів, 1000 конвертів за 10 с; `MAX_PENDING_PER_RECIPIENT` рахується на пристрій.

- [ ] **Step 1: Write the failing tests** (у `batch.test.ts`, хелпер з двома пристроями Боба):
  - `message reaches every device of the recipient` — Аліса шле пачку на Bob.1 і Bob.2 → обидва сокети отримують `msg` з `fromDevice: 1`.
  - `missing device makes the batch stale for that recipient only` — пачка на Bob.1 + Carol.1 без Bob.2 → результати Боба `stale_devices`, Кері — `id`.
  - `own other devices are valid targets` — Alice.1 шле на Alice.2.
  - `ack from one device does not delete the other device's copy`.
  - `inactive device cannot open the socket` → код закриття 4409.
  - оновити наявні тести під поле `device`.
- [ ] **Step 2: Run** `npx vitest run test/batch.test.ts test/relay.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** увесь набір сервера — Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): deliver envelopes per device`.

### Task 6: Підписаний список на клієнті

**Files:**
- Create: `apps/web/src/crypto/deviceList.ts`
- Test: `apps/web/test/deviceList.test.ts`

**Interfaces:**
- Consumes: Task 1 `DeviceList`, `SignedDeviceList`, `canonicalDeviceList`.
- Produces:
  - `signDeviceList(list: DeviceList, signerDeviceId: number, identity: KeyPairType): Promise<SignedDeviceList>`.
  - `verifyDeviceList(s: SignedDeviceList): Promise<boolean>` — підпис коректний ключем пристрою `signerDeviceId` із самого списку, і такий пристрій у списку є.
  - `type ListVerdict = { kind: "first" | "same" | "changed" | "reset" | "rejected"; added: DeviceEntry[]; removed: DeviceEntry[] }`.
  - `judgeDeviceList(prev: SignedDeviceList | undefined, next: SignedDeviceList, expectedUserId: string): Promise<ListVerdict>` — `rejected`, якщо підпис невірний або `userId` чужий, або `version < prev.version`; `same` при тій самій версії й тому самому вмісті (інакше `rejected`); `changed`, якщо підписант був у `prev` з тим самим `identityKey`; `reset` — якщо не був; `first` — якщо `prev` нема.
  - Підпис через `new Crypto().curve`… — виконавець бере той експорт libsignal, що дає `calculateSignature`/`verifySignature` (див. `lib/curve.d.ts`; якщо прямого експорту нема — `@privacyresearch/curve25519-typescript`, що вже стоїть залежністю).

- [ ] **Step 1: Write the failing tests** (`deviceList.test.ts`, ключі з `KeyHelper.generateIdentityKeyPair()`):
  - `signed list verifies, tampered list does not` (змінити `name` після підпису).
  - `signer outside the list is rejected`.
  - `first list is accepted as first`.
  - `new device signed by a known device is changed with added=[device 2]`.
  - `list signed by an unknown device is reset`.
  - `older version is rejected`, `same version with different devices is rejected`.
  - `list for another user is rejected`.
- [ ] **Step 2: Run** `npx vitest run test/deviceList.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): sign and judge device lists`.

### Task 7: Код звірки (SAS)

**Files:**
- Create: `apps/web/src/crypto/linkCode.ts`
- Test: `apps/web/test/linkCode.test.ts`

**Interfaces:**
- Produces:
  - `randomNonce(): string` (32 байти, base64).
  - `commitment(identityKey: string, nonceN: string): Promise<string>`.
  - `checkCommitment(c: string, identityKey: string, nonceN: string): Promise<boolean>`.
  - `sasCode(identityKey: string, nonceN: string, nonceO: string): Promise<string>` — формат `"123 456"` (з провідними нулями).

- [ ] **Step 1: Write the failing tests**: однаковий код з однакових входів; формат `/^\d{3} \d{3}$/`; інший `identityKey` → інший код (на фіксованих векторах); `checkCommitment` false для підміненого ключа; фіксований вектор (обчислити один раз і записати в тест, щоб формула не дрейфувала).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** через `crypto.subtle.digest("SHA-256")`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): link commitment and 6-digit code`.

### Task 8: SignalClient для багатьох пристроїв

**Files:**
- Modify: `apps/web/src/crypto/signal.ts`, `apps/web/src/crypto/store.ts`, `apps/web/src/chat/keysApi.ts`
- Create: `apps/web/src/crypto/directory.ts`
- Test: оновити `apps/web/test/signal.test.ts`; Create `apps/web/test/directory.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 3 маршрути, Task 6 `judgeDeviceList`.
- Produces:
  - `KeysApi`: `uploadKeys(k): Promise<KeysUploadResponse>`, `uploadPreKeys`, `preKeyCount`, `fetchBundle(userId, deviceId): Promise<DeviceBundle>`, `fetchDeviceList(userId): Promise<SignedDeviceList | null>`, `publishDeviceList(s): Promise<void>`, `deviceMe(): Promise<DeviceMe>`.
  - `SignalClient.ensureKeys(name: string): Promise<{ deviceId: number; active: boolean }>` — зберігає `deviceId` у kv; для v0.2.0-клієнта з `uploaded = true` і без `deviceId` бере його з `deviceMe()`.
  - `SignalClient.deviceId: number` (після `ensureKeys`), `SignalClient.identity(): Promise<KeyPairType>`.
  - `encryptFor(userId, deviceId, plaintext)`, `decryptFrom(userId, deviceId, type, body)`, `resetSession(userId, deviceId)`. Блокування — на `userId.deviceId`.
  - `SignalStore`: `identities` за повною адресою `userId.deviceId`; `onIdentityChange(userId, deviceId)`. Наявні записи під ключем `userId` читаються як пристрій 1.
  - `DeviceDirectory` (`directory.ts`): `constructor(api: KeysApi, store: SignalStore, onVerdict: (userId: string, v: ListVerdict) => void)`; `devicesOf(userId, opts?: { refresh?: boolean }): Promise<DeviceEntry[]>` — повертає пристрої з останнього прийнятого списку (кеш у `SignalStore` kv `list:<userId>`), при `refresh` або відсутності — тягне `fetchDeviceList`, судить `judgeDeviceList`, на `rejected` лишає старий; для користувача без списку (ще v0.2.0) — `[{ deviceId: 1, … }]` з ключем із bundle. `publishOwn(change: { add?: DeviceEntry; remove?: number })` — читає свіжий свій список, будує `version + 1`, підписує, публікує; на `409` повторює до 3 разів.

- [ ] **Step 1: Write the failing tests**:
  - `signal.test.ts`: `FakeServer` тримає ключі по `userId.deviceId`; `two devices of bob decrypt their own copies` (Аліса шифрує окремо для bob.1 і bob.2, кожен розшифровує лише свою копію); `legacy client without deviceId learns device 1 from the server`.
  - `directory.test.ts`: `devicesOf returns listed devices`; `forged list keeps the previous devices and reports rejected`; `publishOwn retries on version conflict` (фейковий API кидає 409 один раз); `user without a list is treated as device 1`.
- [ ] **Step 2: Run** `npx vitest run test/signal.test.ts test/directory.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Оновити `keysApi.ts` під нові маршрути.
- [ ] **Step 4: Run** — Expected: PASS (`inbox.test.ts` і `groupFlow.test.ts` можуть падати до Task 9 — виправити там).
- [ ] **Step 5: Commit** `feat(web): per-device Signal sessions and device directory`.

### Task 9: Надсилання й приймання на всі пристрої

**Files:**
- Modify: `apps/web/src/chat/content.ts`, `apps/web/src/chat/outbox.ts`, `apps/web/src/chat/inbox.ts`
- Test: оновити `apps/web/test/inbox.test.ts`, `apps/web/test/groupFlow.test.ts`; Create `apps/web/test/multiDeviceFlow.test.ts`

**Interfaces:**
- Consumes: Task 8 `SignalClient`, `DeviceDirectory`.
- Produces:
  - `Content` += `{ k: "sent"; to: string; inner: Content }` (`to` — userId або `g:<groupId>`), `{ k: "history"; part: number; total: number; data: string }`.
  - `OutboxDeps = { signal; directory: DeviceDirectory; myId: string; send; onStatus }`.
  - `outbox.sendDirect(userId, content, msgId)` і `outbox.sendGroup(group, content, msgId)` — обидва будують одну `send_batch`: копії для всіх пристроїв кожного адресата + `sent`-копії для моїх інших пристроїв. На `stale_devices` для якогось `to` — `devicesOf(to, {refresh:true})`, перешифрувати лише для нього й надіслати другою пачкою (один повтор). Статус: як зараз (`sent` / `partial` / `failed`), рахуючи по адресатах-людях, а не по пристроях; `sent`-копії на статус не впливають.
  - `outbox.sendToDevice(userId, deviceId, content)` — для історії (Task 10).
  - `InboxDeps` += `myDeviceId`, `directory`; `inbox` обробляє `fromDevice`; `sent` від власного пристрою (`from == myId`) зберігає `inner` у чат `to` як повідомлення від `"me"` зі статусом `sent`; `sent` від чужого акаунта відкидається. Скидання сесії — по `from` + `fromDevice`. `history` передає в `onHistory(part, total, data, fromDevice)` (новий колбек у `InboxDeps`), лише від власного акаунта.
  - Нотатки в чаті співрозмовника з `ListVerdict` (`changed`: «У Боба новий пристрій: Firefox на Linux» / «Боб відключив пристрій: …»; `reset`: наявне попередження про зміну ключів) — функція `describeDevices(name, verdict): string | undefined` у `content.ts` або новому `devicesText.ts`.

- [ ] **Step 1: Write the failing tests** у `multiDeviceFlow.test.ts` (розширити `World` з `groupFlow.test.ts`: адреси `id.device`, маршрутизація пачок із перевіркою множини пристроїв як на сервері):
  - `direct message reaches both of bob's devices`.
  - `my message appears on my other device as mine` (`from: "me"`, той самий текст, чат = адресат).
  - `group message reaches every device of every member`.
  - `new device of the recipient: first batch is stale, retry delivers` (Боб додає пристрій 2 після того, як Аліса закешувала список).
  - `sent copy from another account is ignored`.
  - `describeDevices` для `changed` з `added` і `removed`.
- [ ] **Step 2: Run** `npx vitest run test/multiDeviceFlow.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Оновити `inbox.test.ts`, `groupFlow.test.ts` під нові залежності.
- [ ] **Step 4: Run** увесь `npx vitest run` у `apps/web` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): fan out to every device and sync sent messages`.

### Task 10: Перенесення історії

**Files:**
- Modify: `apps/web/src/crypto/localVault.ts`
- Create: `apps/web/src/chat/history.ts`
- Test: `apps/web/test/history.test.ts`

**Interfaces:**
- Consumes: Task 9 `Content.history`, `outbox.sendToDevice`.
- Produces:
  - `LocalVault.allMessages(): Promise<StoredMessage[]>`; `LocalVault.saveIfAbsent(m): Promise<boolean>`.
  - `exportHistory(vault: LocalVault): Promise<string[]>` — JSON `{ chats: ChatMeta[], messages: StoredMessage[] }`, порізаний на шматки ≤ 40 000 символів.
  - `createHistoryImporter(vault, onProgress: (done: number, total: number) => void)` → `{ add(part, total, data, fromDevice): Promise<boolean /* complete */> }` — збирає шматки (по `fromDevice`), після останнього імпортує: чати додає, якщо їх нема (або оновлює, якщо `lastAt` старший у локального), повідомлення — через `saveIfAbsent`.
  - `sendHistory(vault, outbox, myId, deviceId, onProgress)` — шле шматки по одному з паузою 100 мс.

- [ ] **Step 1: Write the failing tests**: `round trip restores chats and messages`; `large history is split into several parts under 40000 chars`; `messages that arrived during transfer are kept` (на приймачі вже є повідомлення з тим самим `id`, але іншим текстом — лишається локальне; і нове повідомлення не з історії не зникає); `parts out of order still assemble`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** увесь набір web — Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): encrypted history transfer to a new device`.

### Task 11: Інтерфейс підключення й пристроїв

**Files:**
- Create: `apps/web/src/chat/deviceName.ts`, `apps/web/src/devices/LinkScreen.tsx`, `apps/web/src/devices/LinkPrompt.tsx`, `apps/web/src/devices/DevicesSection.tsx`, `apps/web/src/devices/linkFlow.ts`
- Modify: `apps/web/src/chat/Messenger.tsx`, `apps/web/src/settings/SecuritySettings.tsx`, `apps/web/src/chat/ChatDetails.tsx`, `apps/web/src/styles.css`
- Test: `apps/web/test/deviceName.test.ts`, `apps/web/test/linkFlow.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 7, 8, 9, 10.
- Produces:
  - `deviceName(ua: string): string` — «Chrome на Windows», «Firefox на Linux», «Safari на iPhone», «Edge на Windows», невідоме → «Браузер».
  - `linkFlow.ts` (чиста логіка, без React, з інжектованим API): `startLink(api, identityKey)` → `{ id, nonceN }` і опитує `GET /api/devices/link/:id` кожні 2 с; на `nonce` — шле `reveal`, повертає `sasCode`; `answerLink(api, req)` на старому — шле `nonce`, чекає `link_reveal`, перевіряє `checkCommitment` і що `identityKey` збігається з ключем пристрою з `GET /api/devices`, повертає `sasCode`; `confirmLink` — `directory.publishOwn({ add })`, потім `sendHistory`.
  - **Новий пристрій** (`LinkScreen`, коли `ensureKeys` повернув `active:false` і `otherActive > 0`): заголовок «Підтвердіть вхід на іншому пристрої», 6 цифр великим кеглем, «Відкрийте Port на пристрої, де ви вже ввійшли, і перевірте, що цифри збігаються.», кнопка `btn-quiet` «Немає доступу до інших пристроїв» → підтвердження «Інші пристрої буде відключено, а історія на цьому пристрої почнеться з нуля. Співрозмовники побачать, що ваш ключ змінився.» → `POST /api/devices/reset` → `publishOwn` v1. Стани: очікування, «Відхилено на іншому пристрої», «Час вийшов» з «Спробувати ще раз», після `done` — «Переносимо історію: N з M», потім месенджер.
  - **Старий пристрій** (`LinkPrompt`, на кадр `link_request`): діалог «Підключити Firefox на Linux?», цифри, «Підключіть, лише якщо ці цифри збігаються з цифрами на новому пристрої.», `btn-ink` «Підключити», `btn-quiet` «Відхилити». Якщо пристроїв уже 5 — «Спершу відключіть один із пристроїв» замість кнопки «Підключити». Розбіжність зобов'язання → «Не вдалося перевірити новий пристрій. Не підключайте його.»
  - **Перший пристрій** (`active:true`, списку нема) — мовчки `publishOwn` v1.
  - **«Безпека» → «Пристрої»** (`DevicesSection`): список `DeviceInfo` (назва, «додано …», «був активний …», «цей пристрій»), «Відключити» для інших (`publishOwn({ remove })`), підтвердження «Відключити Firefox на Linux? На ньому зникне доступ до переписки.»
  - **Кадр `devices_changed`** → `directory.devicesOf(me, {refresh:true})`; якщо цей пристрій зник зі списку — вихід.
  - **«Про чат»**: рядок «Пристроїв: N».

- [ ] **Step 1: Write the failing tests**: `deviceName` для 5 рядків UA; `linkFlow.test.ts` — `both sides show the same code` (фейковий API, що передає нонси між сторонами), `substituted key fails the commitment check`, `rejected request stops polling with rejected`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** логіку й компоненти; стилі через наявні токени й рецепти (`.btn`, `.btn-ink`, `.btn-quiet`, `.card`).
- [ ] **Step 4: Run** `npx vitest run`, `npx tsc -p .`, `sloplint` (`--scope app --genre editorial`) — Expected: PASS, 0 FAIL.
- [ ] **Step 5: Commit** `feat(web): link screens and device management`.

### Task 12: Перевірка на запуску користувача, документація, злиття

**Files:**
- Modify: `README.md`, `docs/superpowers/specs/2026-12-11-multi-device-design.md` (статус «реалізовано»)

- [ ] **Step 1:** Попросити користувача перезапустити `npm run dev:server` (нова схема). Перевірити у вбудованому браузері на `http://localhost:5173` (Аліса, наявна) і в другій вкладці з іншим профілем сховища, наприклад `http://127.0.0.1:5173` (інший origin = окремий IndexedDB = новий пристрій): вхід тим самим номером → екран 6 цифр → підтвердження на першій вкладці → перенесення історії → повідомлення від Боба (`http://[::1]:5173`) приходить на обидва → надіслане з одного видно на іншому → відключення пристрою в «Безпеці».
- [ ] **Step 2:** README: розділ безпеки — кілька пристроїв, підписаний список, звірка цифр, скидання; прибрати «немає кількох пристроїв» з обмежень, додати обмеження зі специфікації.
- [ ] **Step 3: Run** `npm test` і `npm run typecheck` у корені — Expected: обидва набори PASS, типи чисті.
- [ ] **Step 4: Commit** `docs: multi-device`, злити `feature/multi-device` у `develop` з `--no-ff`, запушити `develop` і `feature/multi-device`.
