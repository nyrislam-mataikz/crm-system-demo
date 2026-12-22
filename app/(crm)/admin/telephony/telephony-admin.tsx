"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import type { ExtensionDTO } from "@/lib/server/dal/calls";
import type { SipLineDTO, SipLinesView } from "@/lib/server/softphone-lines";
import { DEFAULT_SIP_SERVER, type LineState } from "@/lib/sipuni/sip-lines";
import { checkSipuniAction, removeSipLineAction, revealSipuniUrlsAction, saveExtensionAction, saveSipLineAction, setCallAutoDealAction } from "./actions";

type Operator = { ext: string | null; name: string };

export function CheckButton({ disabled }: { disabled: boolean }) {
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [operators, setOperators] = useState<Operator[] | null>(null);
  return (
    <div className="space-y-3">
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled}
        loading={pending}
        onClick={() =>
          startTransition(async () => {
            const r = await checkSipuniAction({});
            if (!r.ok) {
              toast.show(r.message, "error");
              return;
            }
            toast.show(r.data.message, r.data.ok ? "success" : "error");
            setOperators(r.data.ok ? r.data.operators : null);
          })
        }
      >
        Проверить подключение
      </Button>
      {operators?.length ? (
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Сотрудники в Sipuni</div>
          <ul className="flex flex-wrap gap-1.5">
            {operators.map((o, i) => (
              <li key={i}>
                <Badge>
                  {o.ext ? `${o.ext} · ` : ""}
                  {o.name || "без имени"}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function UrlRow({ label, hint, masked, full }: { label: string; hint: string; masked: string; full: string | null }) {
  const toast = useToast();
  return (
    <div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">{label}</div>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md bg-sunken px-3 py-2">{full ?? masked}</code>
        {full ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void navigator.clipboard.writeText(full).then(
                () => toast.show("Адрес скопирован", "success"),
                () => toast.show("Не удалось скопировать — выделите адрес вручную", "error"),
              )
            }
          >
            Копировать
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-subtle">{hint}</p>
    </div>
  );
}

export function UrlsSection({ masked }: { masked: { events: string; responsible: string } | null }) {
  const toast = useToast();
  const [full, setFull] = useState<{ events: string; responsible: string } | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <Card>
      <CardHeader
        eyebrow="Кабинет Sipuni"
        title="Адреса для настройки АТС"
        actions={
          masked && !full ? (
            <Button
              size="sm"
              variant="secondary"
              loading={pending}
              onClick={() =>
                startTransition(async () => {
                  const r = await revealSipuniUrlsAction({});
                  if (!r.ok) toast.show(r.message, "error");
                  else setFull(r.data);
                })
              }
            >
              Показать полностью
            </Button>
          ) : null
        }
      />
      {masked ? (
        <div className="space-y-5 p-5 text-sm">
          <UrlRow
            label="События АТС"
            masked={masked.events}
            full={full?.events ?? null}
            hint="Sipuni → «Интеграции» → «Интеграция по API» → «События на АТС» → вставьте адрес и сохраните. Без него CRM не узнает о звонках."
          />
          <UrlRow
            label="Звонок ответственному менеджеру (необязательно)"
            masked={masked.responsible}
            full={full?.responsible ?? null}
            hint="В схеме входящих звонков добавьте шаг «HTTP-запрос» с этим адресом: звонок клиента сначала пойдёт менеджеру его открытой сделки."
          />
          <p className="text-subtle">В адресах — секретный ключ: не пересылайте их и не публикуйте. Показ адресов записывается в журнал действий.</p>
        </div>
      ) : (
        <EmptyState title="Секрет вебхука не задан" text="Задайте SIPUNI_WEBHOOK_TOKEN в настройках сервера — здесь появятся адреса для кабинета Sipuni." />
      )}
    </Card>
  );
}

export function AutoDealToggle({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [checked, setChecked] = useState(enabled);
  const [pending, startTransition] = useTransition();
  return (
    <label className="flex items-start gap-2">
      <input
        type="checkbox"
        className="mt-0.5 size-4 accent-accent"
        checked={checked}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.checked;
          setChecked(next);
          startTransition(async () => {
            const r = await setCallAutoDealAction({ enabled: next });
            if (!r.ok) {
              setChecked(!next);
              toast.show(r.message, "error");
            } else router.refresh();
          });
        }}
      />
      <span>
        Создавать сделку «Новая заявка», если звонит незнакомый номер
        <span className="block text-subtle">Клиент и сделка без ответственного появятся сразу, ещё до ответа на звонок.</span>
      </span>
    </label>
  );
}

function ExtensionRow({ e }: { e: ExtensionDTO }) {
  const router = useRouter();
  const toast = useToast();
  const [value, setValue] = useState(e.ext ?? "");
  const [pending, startTransition] = useTransition();
  const dirty = value.trim() !== (e.ext ?? "");
  return (
    <li className="flex flex-wrap items-center gap-3 px-5 py-3">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{e.fullName}</div>
        <div className="text-xs text-subtle">
          {e.role === "admin" ? "Руководитель" : "Менеджер"}
          {!e.active ? " · отключён" : ""}
        </div>
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          startTransition(async () => {
            const r = await saveExtensionAction({ userId: e.id, ext: value });
            if (!r.ok) {
              toast.show(r.fieldErrors?.ext?.[0] ?? r.message, "error");
              return;
            }
            toast.show(value.trim() ? `Внутренний номер ${value.trim()} сохранён` : "Внутренний номер убран", "success");
            router.refresh();
          });
        }}
      >
        <label htmlFor={`ext-${e.id}`} className="sr-only">
          Внутренний номер: {e.fullName}
        </label>
        <Input
          id={`ext-${e.id}`}
          value={value}
          onChange={(ev) => setValue(ev.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          placeholder="напр. 201"
          className="w-28"
        />
        <Button type="submit" size="sm" variant={dirty ? "primary" : "ghost"} disabled={!dirty} loading={pending}>
          Сохранить
        </Button>
      </form>
    </li>
  );
}

export function ExtensionsSection({ extensions }: { extensions: ExtensionDTO[] }) {
  return (
    <Card>
      <CardHeader eyebrow="Сотрудники" title="Внутренние номера Sipuni" />
      <p className="px-5 pt-4 text-sm text-muted">
        По внутреннему номеру CRM понимает, кто ответил на звонок, и на чей телефон звонить, когда менеджер нажимает «Позвонить». Номер — короткий, как в
        кабинете Sipuni (например, 201).
      </p>
      {extensions.length === 0 ? (
        <EmptyState title="Сотрудников нет" text="Добавьте менеджеров в разделе «Команда»." />
      ) : (
        <ul className="divide-y divide-rule">
          {extensions.map((e) => (
            <ExtensionRow key={e.id} e={e} />
          ))}
        </ul>
      )}
    </Card>
  );
}

// ── SIP-номера звонилки ──

const STATE: Record<LineState, { tone: "success" | "danger" | "warning" | "neutral"; label: string; hint: string }> = {
  registered: { tone: "success", label: "Подключён", hint: "Шлюз вошёл в Sipuni под этим номером: звонилка в CRM звонит и принимает звонки." },
  rejected: { tone: "danger", label: "Ошибка входа", hint: "Sipuni не принял логин или пароль. Проверьте их в кабинете Sipuni и сохраните номер заново." },
  unregistered: { tone: "warning", label: "Не подключён", hint: "Шлюз пока не вошёл в Sipuni под этим номером. Если через пару минут не изменится — проверьте логин и пароль." },
  pending: { tone: "neutral", label: "Применяется…", hint: "Шлюз подключает изменения — обычно несколько секунд." },
  failed: { tone: "danger", label: "Не применилось", hint: "Шлюз не принял настройки. Сохраните номер ещё раз; если не поможет — напишите разработчику." },
  unknown: { tone: "neutral", label: "Нет данных", hint: "Шлюз ещё не сообщил состояние." },
};

function SipLineRow({ line, holder }: { line: SipLineDTO; holder: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const s = STATE[line.state];
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
      <div className="w-14 font-semibold tabular-nums">{line.ext}</div>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{holder ?? <span className="text-subtle">ни у кого в CRM</span>}</div>
        <div className="text-xs tabular-nums text-subtle">логин {line.login}</div>
      </div>
      <Badge tone={s.tone} title={s.hint}>
        {s.label}
      </Badge>
      <Button
        size="sm"
        variant="ghost"
        loading={pending}
        onClick={() => {
          if (!window.confirm(`Удалить SIP-номер ${line.ext}? Звонилка в CRM для этого номера перестанет работать.`)) return;
          startTransition(async () => {
            const r = await removeSipLineAction({ ext: line.ext });
            if (!r.ok) {
              toast.show(r.message, "error");
              return;
            }
            toast.show(`Номер ${line.ext} удалён`, "success");
            router.refresh();
          });
        }}
      >
        Удалить
      </Button>
    </li>
  );
}

function SipLineForm({ server, existing, suggestions }: { server: string | null; existing: string[]; suggestions: { ext: string; name: string }[] }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [ext, setExt] = useState("");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [host, setHost] = useState(DEFAULT_SIP_SERVER);
  const [errors, setErrors] = useState<Record<string, string>>({});

  return (
    <form
      className="space-y-4 border-t border-rule p-5"
      autoComplete="off"
      onSubmit={(ev) => {
        ev.preventDefault();
        const e = ext.trim();
        if (existing.includes(e) && !window.confirm(`Номер ${e} уже есть. Заменить логин и пароль?`)) return;
        startTransition(async () => {
          const r = await saveSipLineAction({ ext: e, login, password, ...(server ? {} : { server: host }) });
          if (!r.ok) {
            setErrors(Object.fromEntries(Object.entries(r.fieldErrors ?? {}).map(([k, v]) => [k, v[0] ?? ""])));
            toast.show(r.fieldErrors ? "Проверьте поля" : r.message, "error");
            return;
          }
          setErrors({});
          setExt("");
          setLogin("");
          setPassword("");
          toast.show(`Номер ${e} ${r.data.replaced ? "заменён" : "добавлен"} — шлюз подключит его за несколько секунд`, "success");
          router.refresh();
        });
      }}
    >
      <div className="text-sm font-semibold">Добавить или заменить номер</div>
      <div className="grid gap-x-4 sm:grid-cols-3">
        <Field label="Внутренний номер" htmlFor="sip-ext" error={errors.ext} hint={suggestions.length ? `Без SIP: ${suggestions.map((s) => `${s.ext} ${s.name}`).join(", ")}` : undefined}>
          <Input
            id="sip-ext"
            value={ext}
            onChange={(ev) => setExt(ev.target.value.replace(/\D/g, "").slice(0, 5))}
            inputMode="numeric"
            placeholder="напр. 204"
            list="sip-ext-suggestions"
            required
          />
          <datalist id="sip-ext-suggestions">
            {suggestions.map((s) => (
              <option key={s.ext} value={s.ext}>
                {s.name}
              </option>
            ))}
          </datalist>
        </Field>
        <Field label="Логин SIP" htmlFor="sip-login" error={errors.login}>
          <Input id="sip-login" value={login} onChange={(ev) => setLogin(ev.target.value.replace(/\D/g, "").slice(0, 20))} inputMode="numeric" placeholder="напр. 012345100009" autoComplete="off" required />
        </Field>
        <Field label="Пароль SIP" htmlFor="sip-password" error={errors.password}>
          {/* new-password: браузер не подставит сюда сохранённый пароль от CRM */}
          <Input id="sip-password" type="password" value={password} onChange={(ev) => setPassword(ev.target.value)} maxLength={64} autoComplete="new-password" spellCheck={false} required />
        </Field>
      </div>
      {server ? null : (
        <Field label="Сервер Sipuni" htmlFor="sip-server" error={errors.server} hint="Задаётся один раз — общий для всех номеров.">
          <Input id="sip-server" value={host} onChange={(ev) => setHost(ev.target.value)} autoComplete="off" className="sm:max-w-xs" />
        </Field>
      )}
      <p className="text-sm text-subtle">
        Где взять: кабинет Sipuni → «Пользователи» → сотрудник → «Устройства для звонков» → «Другое SIP устройство» (сделайте его активным) → Сервер,
        Логин и Пароль. Пока активно «Другое SIP устройство», приложение Sipuni у сотрудника не звонит — звонки идут в CRM.
      </p>
      <Button type="submit" loading={pending} disabled={!ext || !login || !password}>
        Сохранить номер
      </Button>
    </form>
  );
}

export function SipLinesSection({ view, holders }: { view: SipLinesView | null; holders: Record<string, string> }) {
  const router = useRouter();
  const lines = view?.configured ? view.lines : [];
  const applying = lines.some((l) => l.state === "pending");

  // пока шлюз применяет изменения — обновляем состояние сами (не дольше полутора минут)
  useEffect(() => {
    if (!applying) return;
    const started = Date.now();
    const id = setInterval(() => {
      if (Date.now() - started > 90_000) clearInterval(id);
      else router.refresh();
    }, 4000);
    return () => clearInterval(id);
  }, [applying, router]);

  const suggestions = Object.entries(holders)
    .filter(([ext]) => /^\d{3,5}$/.test(ext) && !lines.some((l) => l.ext === ext))
    .map(([ext, name]) => ({ ext, name }))
    .sort((a, b) => a.ext.localeCompare(b.ext));

  return (
    <Card>
      <CardHeader eyebrow="Звонилка в CRM" title="Номера для звонков из CRM (SIP)" />
      <p className="px-5 pt-4 text-sm text-muted">
        Чтобы менеджер звонил и принимал звонки прямо в CRM, его внутреннему номеру нужен SIP-номер из Sipuni. Добавьте его здесь — шлюз подключит номер сам,
        без программиста. Внутренний номер сотруднику назначается выше, в «Внутренних номерах Sipuni».
      </p>
      {view === null ? (
        <EmptyState title="Не удалось прочитать номера" text="Файл SIP-номеров на сервере повреждён — напишите разработчику." />
      ) : !view.configured ? (
        <p className="px-5 pb-5 pt-3 text-sm text-subtle">На этом сервере номера звонилки из CRM не настраиваются (нет шлюза).</p>
      ) : (
        <>
          {lines.length === 0 ? (
            <p className="px-5 pb-1 pt-3 text-sm text-subtle">Номеров пока нет.</p>
          ) : (
            <ul className="mt-2 divide-y divide-rule">
              {lines.map((l) => (
                <SipLineRow key={l.ext} line={l} holder={holders[l.ext] ?? null} />
              ))}
            </ul>
          )}
          {view.checkedAt ? (
            <p className="px-5 pb-2 text-xs text-subtle">
              Состояние проверено {new Date(view.checkedAt).toLocaleString("ru-RU", { timeZone: "Asia/Almaty", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
            </p>
          ) : null}
          <SipLineForm
            server={view.server}
            existing={lines.map((l) => l.ext)}
            suggestions={suggestions}
          />
        </>
      )}
    </Card>
  );
}
