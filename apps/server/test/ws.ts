import WebSocket from "ws";

export type Msg = Record<string, unknown>;

export function connect(base: string, cookie?: string, origin?: string) {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (origin) headers.origin = origin;
  const ws = new WebSocket(`${base}/ws`, { headers });
  const inbox: Msg[] = [];
  const waiters: ((m: Msg) => void)[] = [];
  ws.on("message", (d) => {
    const m = JSON.parse(String(d));
    const w = waiters.shift();
    if (w) w(m);
    else inbox.push(m);
  });
  const next = () =>
    new Promise<Msg>((resolve, reject) => {
      const m = inbox.shift();
      if (m) return resolve(m);
      waiters.push(resolve);
      setTimeout(() => reject(new Error("timeout waiting for ws message")), 3000);
    });
  const open = new Promise<void>((r) => ws.once("open", () => r()));
  const closed = new Promise<number>((r) => ws.once("close", (code) => r(code)));
  return { ws, next, open, closed, inbox, send: (m: Msg) => ws.send(JSON.stringify(m)) };
}
