import type { ClientFrame, ServerFrame } from "@port/shared";

/** WebSocket with automatic reconnect and an outgoing queue while disconnected. */
export class ChatSocket {
  private ws?: WebSocket;
  private queue: string[] = [];
  private closed = false;
  private retry = 0;

  constructor(
    private onFrame: (f: ServerFrame) => void,
    private onStatus: (online: boolean) => void,
    private onUnauthorized: () => void,
  ) {
    this.connect();
  }

  private connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onStatus(true);
      for (const m of this.queue.splice(0)) ws.send(m);
    };
    ws.onmessage = (e) => this.onFrame(JSON.parse(String(e.data)) as ServerFrame);
    ws.onclose = (e) => {
      this.onStatus(false);
      if (e.code === 4401 || e.code === 4409) return this.onUnauthorized(); // signed out, or this device was disconnected
      if (this.closed) return;
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  send(f: ClientFrame) {
    const m = JSON.stringify(f);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(m);
    else this.queue.push(m);
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }
}
