"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { formatDayMonth, toBizParts } from "@/lib/domain/dates";
import { formatPhone } from "@/lib/domain/phone";
import type { WaStatus } from "@/lib/server/wa/client";
import { logoutWhatsAppAction, reconnectWhatsAppAction } from "./actions";

// Прямое подключение WhatsApp: QR-код, состояние, переподключение, отключение.
// Пока не подключено — опрашиваем состояние каждые 3 с (QR меняется примерно раз в 20 с), подключено — раз в 30 с.

type Tone = "success" | "warning" | "danger" | "neutral";

const STATE: Record<WaStatus["state"], { label: string; tone: Tone }> = {
  starting: { label: "Запускается", tone: "warning" },
  connecting: { label: "Подключается", tone: "warning" },
  qr: { label: "Нужно отсканировать QR-код", tone: "danger" },
  open: { label: "Подключён", tone: "success" },
  closed: { label: "Связь потеряна, переподключается", tone: "warning" },
  logged_out: { label: "Отключён от WhatsApp", tone: "danger" },
  replaced: { label: "Подключение занято другим устройством", tone: "danger" },
};

function when(iso: string | null): string {
  if (!iso) return "";
  const { date, time } = toBizParts(new Date(iso));
  return `${formatDayMonth(date)} ${time}`;
}

export function WhatsAppConnect({ initial }: { initial: WaStatus | null }) {
  const router = useRouter();
  const toast = useToast();
  const [status, setStatus] = useState<WaStatus | null>(initial);
  const [failed, setFailed] = useState(initial === null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<"reconnect" | "logout" | null>(null);
  const [, startTransition] = useTransition();
  const wasOpen = status?.state === "open";

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (document.visibilityState === "visible") {
        try {
          const res = await fetch("/api/admin/wa/status", { cache: "no-store" });
          if (!stop && res.ok) {
            const body = (await res.json()) as { status: WaStatus | null };
            setStatus(body.status);
            setFailed(body.status === null);
            if (body.status?.state === "open" && !wasOpen) router.refresh();
          }
        } catch {
          // следующая попытка — по таймеру
        }
      }
      if (!stop) timer = setTimeout(tick, status?.state === "open" ? 30_000 : 3000);
    };
    timer = setTimeout(tick, status?.state === "open" ? 30_000 : 3000);
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [status?.state, wasOpen, router]);

  const run = (kind: "reconnect" | "logout") => {
    setBusy(kind);
    startTransition(async () => {
      const r = kind === "reconnect" ? await reconnectWhatsAppAction({}) : await logoutWhatsAppAction({});
      setBusy(null);
      setConfirm(false);
      if (!r.ok) toast.show(r.message, "error");
      else toast.show(r.data.message, r.data.ok ? "success" : "error");
      router.refresh();
    });
  };

  const st = status ? STATE[status.state] : null;

  return (
    <Card>
      <CardHeader
        eyebrow="WhatsApp"
        title="Подключение напрямую"
        actions={failed ? <Badge tone="danger">служба не отвечает</Badge> : st ? <Badge tone={st.tone}>{st.label}</Badge> : null}
      />
      <div className="space-y-5 p-5 text-sm">
        {failed || !status ? (
          <p className="text-danger">
            Служба WhatsApp на сервере не отвечает. Проверьте, запущена ли она (demo-wa), и обновите страницу. Пока она не работает, сообщения из WhatsApp в CRM
            не приходят.
          </p>
        ) : null}

        {status?.state === "qr" && status.qr ? (
          <div className="flex flex-col gap-4 sm:flex-row">
            {/* QR-код приходит с сервера как data:image — для этого нет внешних адресов */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={status.qr} alt="QR-код для подключения WhatsApp" width={256} height={256} className="size-64 shrink-0 rounded-md border border-rule bg-white p-2" />
            <ol className="list-decimal space-y-1.5 pl-5 text-muted">
              <li>
                На телефоне с номером компании откройте <span className="font-semibold text-ink">WhatsApp</span>.
              </li>
              <li>
                Меню (⋮ или «Настройки») → <span className="font-semibold text-ink">«Связанные устройства»</span> → «Привязка устройства».
              </li>
              <li>Наведите камеру на этот QR-код. Код обновляется сам, если вы не успели.</li>
              <li>После подключения CRM подтянет переписку за последние месяцы: это займёт несколько минут.</li>
            </ol>
          </div>
        ) : null}

        {status?.state === "open" ? (
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Номер</dt>
              <dd className="font-semibold">
                {status.me ? formatPhone(`+${status.me.phone}`) : "—"}
                {status.me?.name ? <span className="font-normal text-muted"> · {status.me.name}</span> : null}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Подключён</dt>
              <dd>{when(status.connectedAt) || "—"}</dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Последнее событие</dt>
              <dd>{when(status.lastEventAt) || "пока не было"}</dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">История переписки</dt>
              <dd>
                {status.history.messages ? `${status.history.messages} сообщений` : "ещё не пришла"}
                {status.history.messages && !status.history.done ? " · продолжается" : ""}
              </dd>
            </div>
            {status.outbox.pending ? (
              <div className="sm:col-span-2">
                <dt className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Ждут передачи в CRM</dt>
                <dd className="text-warning">
                  {status.outbox.pending} событий{status.outbox.lastError ? ` · ${status.outbox.lastError}` : ""}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : null}

        {status && status.state !== "open" && status.state !== "qr" ? (
          <p className="text-muted">
            {status.state === "replaced"
              ? "Кто-то открыл эту же сессию WhatsApp в другом месте. Через полминуты мост попробует снова."
              : status.state === "logged_out"
                ? "Устройство отвязано от WhatsApp. Сейчас появится новый QR-код."
                : "Подождите несколько секунд."}
            {status.lastDisconnect ? <span className="text-subtle"> Последний обрыв: {when(status.lastDisconnect.at)}.</span> : null}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" loading={busy === "reconnect"} disabled={failed} onClick={() => run("reconnect")}>
            Переподключить
          </Button>
          {status?.state === "open" || status?.state === "closed" || status?.state === "replaced" ? (
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirm(true)}>
              Отключить от WhatsApp
            </Button>
          ) : null}
        </div>
      </div>

      {confirm ? (
        <Dialog open onClose={() => setConfirm(false)} title="Отключить CRM от WhatsApp?" className="sm:max-w-md">
          <p className="mb-5 text-sm text-muted">
            Сообщения перестанут приходить в CRM, пока кто-нибудь не отсканирует новый QR-код. Переписка, сделки и клиенты в CRM остаются.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Отмена
            </Button>
            <Button variant="danger" loading={busy === "logout"} onClick={() => run("logout")}>
              Отключить
            </Button>
          </div>
        </Dialog>
      ) : null}
    </Card>
  );
}
