// «АТС» для имитатора Sipuni. Только DOM API и textContent — без innerHTML с данными.

const $ = (id) => document.getElementById(id);
let state = { clients: [], employees: [], calls: [], log: [], crm: "", options: {} };
let busy = false;

async function post(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  return res.json().catch(() => ({}));
}

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined) node.append(c);
  return node;
}

const time = (ms) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Almaty" });
const btn = (text, cls, fn) => el("button", { class: `act ${cls}`, onclick: () => run(fn) }, text);

function render() {
  $("crm-link").href = state.crm;
  $("o-auto").checked = Boolean(state.options.autoCallback);
  $("clients").replaceChildren(
    ...state.clients.map((c) =>
      el(
        "div",
        { class: "item" },
        el("b", {}, c.name),
        el("small", {}, c.phone),
        el(
          "div",
          { class: "row", style: "margin: 6px 0 0" },
          btn("📞 Позвонить в компанию", "primary", () => post("/__sim/incoming", { client: c.key })),
          ...state.employees.map((e) => btn(`${e.ext} звонит клиенту`, "", () => post("/__sim/outgoing", { client: c.key, ext: e.ext }))),
        ),
      ),
    ),
  );
  $("calls").replaceChildren(
    ...state.calls.map((c) => {
      const ringing = Object.entries(c.legs).filter(([, s]) => s === "ringing").map(([e]) => e);
      const actions = [];
      if (!c.ended) {
        for (const ext of ringing) actions.push(btn(`✓ ${ext} ответил`, "ok", () => post("/__sim/answer", { call: c.id, ext })));
        if (c.direction === "out" && !c.clientAnswered && (!c.callbackId || c.answeredBy)) actions.push(btn("Клиент взял трубку", "ok", () => post("/__sim/client-answer", { call: c.id })));
        actions.push(btn("Положить трубку", "bad", () => post("/__sim/hangup", { call: c.id })));
        if (c.direction === "out" && !c.clientAnswered) actions.push(btn("Занято", "", () => post("/__sim/hangup", { call: c.id, status: "BUSY" })));
      }
      const status = c.ended ? `завершён: ${c.result}` : ringing.length ? `звонит у ${ringing.join(", ")}` : c.answeredBy || c.clientAnswered ? "разговор" : "набор…";
      return el(
        "div",
        { class: "item" },
        el("b", {}, `${c.direction === "in" ? "Входящий" : c.callbackId ? "Из CRM" : "Исходящий"} · ${c.client.name}`),
        el("small", { class: ringing.length && !c.ended ? "ring" : "" }, `${status} · ${c.id}`),
        actions.length ? el("div", { class: "row", style: "margin: 6px 0 0" }, ...actions) : null,
      );
    }),
  );
  $("log").replaceChildren(
    ...state.log.map((l) =>
      el("div", {}, `${time(l.at)} ${l.text} `, l.status !== undefined ? el("span", { class: l.status >= 200 && l.status < 300 ? "s-ok" : "s-bad" }, `→ ${l.status || "нет связи"}`) : null),
    ),
  );
}

async function refresh() {
  try {
    state = await (await fetch("/__sim/state", { cache: "no-store" })).json();
    render();
  } catch {
    // имитатор перезапускается
  }
}

async function run(fn) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } finally {
    busy = false;
    await refresh();
  }
}

$("o-auto").addEventListener("change", (e) => run(() => post("/__sim/options", { autoCallback: e.target.checked })));
$("s-bad").addEventListener("click", () => run(() => post("/__sim/bad-token")));
$("s-new").addEventListener("click", () => run(() => post("/__sim/new-client")));

refresh();
setInterval(() => !busy && refresh(), 1200);
