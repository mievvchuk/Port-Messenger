export interface SmsProvider {
  send(phone: string, text: string): Promise<void>;
}

export interface EmailProvider {
  send(to: string, subject: string, text: string): Promise<void>;
}

/** Dev-only: prints messages to the server console. Never use in production. */
export class ConsoleSmsProvider implements SmsProvider {
  async send(phone: string, text: string) {
    console.log(`[DEV SMS] to ${phone}: ${text}`);
  }
}

export class ConsoleEmailProvider implements EmailProvider {
  async send(to: string, subject: string, text: string) {
    console.log(`[DEV EMAIL] to ${to} | ${subject}: ${text}`);
  }
}

/** Test double: remembers every message sent. */
export class FakeProvider implements SmsProvider, EmailProvider {
  sent: { to: string; text: string }[] = [];
  async send(to: string, a: string, b?: string) {
    this.sent.push({ to, text: b ?? a });
  }
  last(to: string): string | undefined {
    return this.sent.filter((m) => m.to === to).at(-1)?.text;
  }
}
