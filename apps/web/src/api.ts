export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? "unknown");
  return data as T;
}

const MESSAGES: Record<string, string> = {
  invalid_phone: "Невірний номер телефону. Вкажіть його з кодом країни, напр. +380…",
  invalid_code: "Невірний або прострочений код.",
  too_many_requests: "Забагато спроб. Зачекайте хвилину і спробуйте знову.",
  invalid_request: "Перевірте введені дані.",
  invalid_password: "Невірний пароль.",
  weak_password: "Пароль має містити щонайменше 8 символів.",
  not_found: "Не знайдено.",
  already_enabled: "Двоетапна перевірка вже увімкнена.",
  no_recovery_email: "Email для відновлення не налаштовано.",
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return MESSAGES[e.code] ?? `Помилка: ${e.code}`;
  return "Немає з'єднання з сервером.";
}
