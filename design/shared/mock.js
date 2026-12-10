// Interaction for the design studies: switch chats, send a message, show states via ?state=.
(() => {
  const data = window.PORT_DATA;
  const body = document.body;
  const state = new URLSearchParams(location.search).get("state");
  if (["empty", "loading", "error"].includes(state)) body.dataset.state = state;

  const $ = (s, r = document) => r.querySelector(s);
  const thread = $("[data-thread]");
  const tpl = (k) => document.getElementById(`tpl-${k}`);

  function bubble(m) {
    const t = tpl(m.k) ?? tpl("in");
    const node = t.content.firstElementChild.cloneNode(true);
    const set = (f, v) => { const el = $(`[data-f="${f}"]`, node); if (el) { if (v) el.textContent = v; else el.remove(); } };
    set("text", m.text); set("time", m.time); set("sender", m.from); set("status", m.status);
    return node;
  }

  function open(id) {
    const chat = data[id];
    if (!chat || !thread) return;
    document.querySelectorAll("[data-chat-id]").forEach((row) => {
      const on = row.dataset.chatId === id;
      row.toggleAttribute("aria-current", on);
      if (on) row.querySelector("[data-f=unread]")?.remove();
    });
    document.querySelectorAll("[data-chat-title]").forEach((el) => (el.textContent = chat.title));
    document.querySelectorAll("[data-chat-sub]").forEach((el) => (el.textContent = chat.sub));
    body.dataset.group = chat.group ? "yes" : "no";
    const members = $("[data-members]");
    if (members && chat.members) {
      const item = tpl("member");
      members.replaceChildren(...chat.members.map((name) => {
        const li = item.content.firstElementChild.cloneNode(true);
        $("[data-f=name]", li).textContent = name;
        const initial = $("[data-f=initial]", li); if (initial) initial.textContent = name.slice(0, 1);
        return li;
      }));
    }
    thread.dataset.chat = id;
    thread.replaceChildren(...chat.messages.map(bubble));
    thread.scrollTop = thread.scrollHeight;
    body.dataset.view = "chat";
  }

  document.addEventListener("click", (e) => {
    const row = e.target.closest("[data-chat-id]");
    if (row) { e.preventDefault(); open(row.dataset.chatId); return; }
    if (e.target.closest("[data-back]")) { body.dataset.view = "list"; return; }
    const toggle = e.target.closest("[data-toggle]");
    if (toggle) {
      const key = toggle.dataset.toggle;
      const target = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
      const on = target ? getComputedStyle(target).display === "none" : body.dataset[key] !== "open";
      body.dataset[key] = on ? "open" : "closed";
      toggle.setAttribute("aria-expanded", String(on));
    }
    if (e.target.closest("[data-retry]")) { delete body.dataset.state; }
  });

  const initial = new URLSearchParams(location.search).get("chat");
  if (initial) open(initial);

  const form = $("[data-composer]");
  form?.addEventListener("submit", (e) => {
    e.preventDefault();
    const input = form.querySelector("textarea, input");
    const text = input.value.trim();
    if (!text || !thread) return;
    const now = new Date().toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });
    const msg = { k: "out", text, time: now, status: "надсилається" };
    const id = thread.dataset.chat;
    if (data[id]) data[id].messages.push(msg);
    const node = bubble(msg);
    thread.append(node);
    thread.scrollTop = thread.scrollHeight;
    input.value = "";
    input.dispatchEvent(new Event("input"));
    setTimeout(() => { const s = node.querySelector("[data-f=status]"); if (s) s.textContent = "доставлено"; msg.status = "доставлено"; }, 700);
  });
  form?.querySelector("textarea")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
  });
})();
