import type { Metadata } from "next";
import { ROLE_LABEL } from "@/components/shell/app-shell";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { formatDateRu, toBizParts } from "@/lib/domain/dates";
import { formatPhone } from "@/lib/domain/phone";
import { requireRole } from "@/lib/server/auth";
import { listTeam } from "@/lib/server/dal/users";
import { listShiftsToday } from "@/lib/server/dal/shifts";
import { sharedPoolOpen } from "@/lib/server/dal/shared-pool";
import { mapDbError } from "@/lib/server/errors";
import { getRequestId } from "@/lib/server/request";
import { createUserClient } from "@/lib/server/supabase/user";
import { CreateUser } from "./create-user";
import { SharedPoolButton } from "./distribution";
import { IgnoredPhones } from "./ignored-phones";
import { listIgnoredPhones } from "@/lib/server/dal/ignored-phones";
import { MemberActions } from "./member-actions";
import { ShiftControl } from "./shift-control";

/** Сколько открытых сделок общих (ещё не разобраны) и сколько ждут ответственного. */
async function distributionCounts(): Promise<{ shared: number; waiting: number }> {
  const db = await createUserClient();
  const base = () => db.from("deals").select("id", { count: "exact", head: true }).eq("status", "open").is("archived_at", null);
  const [shared, waiting] = await Promise.all([base().eq("shared", true), base().is("owner_id", null)]);
  if (shared.error) throw mapDbError(shared.error);
  if (waiting.error) throw mapDbError(waiting.error);
  return { shared: shared.count ?? 0, waiting: waiting.count ?? 0 };
}

export const metadata: Metadata = { title: "Команда" };

export default async function TeamPage() {
  const user = await requireRole("admin");
  const [team, shifts, pool, counts, ignored] = await Promise.all([
    listTeam(user, await getRequestId()),
    listShiftsToday(),
    sharedPoolOpen(),
    distributionCounts(),
    listIgnoredPhones(user),
  ]);
  const recipients = team.filter((m) => m.active && m.role !== "measurer").map((m) => ({ id: m.id, name: m.fullName, team: m.team }));
  const rotation = team.filter((m) => m.active && m.autoAssign && m.team === "sales" && m.role !== "measurer");
  const onShiftNow = rotation.filter((m) => shifts.get(m.id)?.onShift).length;

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-eyebrow text-subtle">Управление</div>
          <h1 className="mt-1 font-display text-2xl font-semibold tracking-display">Команда</h1>
        </div>
        <CreateUser />
      </div>

      <Card className="mb-5">
        <CardHeader eyebrow="Заявки" title="Распределение" />
        <div className="space-y-4 p-5 text-sm">
          <p className="text-muted">
            Новые заявки раздаются по кругу, поровну, тем, у кого включено «Получает новые заявки» и кто сейчас на смене — менеджер сам нажимает
            «Начать смену». Кто начал смену после начала рабочего дня, в этот день получает только часть заявок (доля — в «Настройках»). Ночные
            заявки ждут опоздавших до начала дня плюс время ожидания из «Настроек», потом делятся только между теми, кто на смене. Пока заявка
            ждёт, её видят все менеджеры и могут взять сами. Клиент, у которого раньше была сделка, возвращается к прежнему менеджеру: сделку
            из «Отказа» CRM сама возвращает в работу. Менеджер видит только свои сделки и не может передать сделку другому — ответственного
            меняет руководитель: в карточке сделки, у многих сразу — в «Сделках» → «Выбрать», все сделки ушедшего или заболевшего — кнопкой
            «Передать сделки» в его строке ниже.
          </p>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <span>
              В круге: <span className="font-semibold">{rotation.length}</span>, сейчас на смене: <span className="font-semibold">{onShiftNow}</span>
            </span>
            <span>
              Ждут ответственного: <span className="font-semibold">{counts.waiting}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-rule px-4 py-3">
            <div>
              <div className="font-semibold">Общие сделки (были до 06.11){pool ? `: осталось ${counts.shared}` : " — раздача закончена"}</div>
              <div className="text-muted">
                {pool
                  ? "Их видят все менеджеры с кнопкой «Взять эту сделку»; взятая пропадает у остальных. Когда разберут — закончите раздачу: оставшиеся останутся у текущих ответственных."
                  : "Каждая сделка видна только своему ответственному и вам."}
              </div>
            </div>
            <SharedPoolButton open={pool} left={counts.shared} />
          </div>
        </div>
      </Card>

      <Card>
        <ul className="divide-y divide-rule">
          {team.map((m) => (
            <li key={m.id} className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{m.fullName}</span>
                  <Badge tone={m.role === "admin" ? "accent" : "neutral"}>{ROLE_LABEL[m.role]}</Badge>
                  {!m.active ? <Badge tone="danger">{m.deactivatedAt ? `Отключён ${formatDateRu(toBizParts(new Date(m.deactivatedAt)).date)}` : "Отключён"}</Badge> : null}
                  {m.mustChangePassword && m.active ? <Badge tone="warning">Временный пароль</Badge> : null}
                  {m.telegramLinked ? <Badge tone="success">Telegram</Badge> : null}
                  {m.active && m.autoAssign && m.team === "sales" && m.role !== "measurer" ? (
                    <ShiftControl userId={m.id} onShift={shifts.get(m.id)?.onShift ?? false} since={shifts.get(m.id)?.since ?? null} late={shifts.get(m.id)?.late ?? false} />
                  ) : null}
                </div>
                <div className="mt-1 truncate text-sm text-muted">
                  {m.email}
                  {m.phone ? ` · ${formatPhone(m.phone)}` : ""}
                </div>
              </div>
              <MemberActions userId={m.id} fullName={m.fullName} openDeals={m.openDeals} recipients={recipients} role={m.role} team={m.team} autoAssign={m.autoAssign} canReversePayments={m.canReversePayments} seesWorkshopDeals={m.seesWorkshopDeals} seesSalesDeals={m.seesSalesDeals} active={m.active} version={m.version} isSelf={m.id === user.id} />
            </li>
          ))}
        </ul>
      </Card>
      <IgnoredPhones
        staff={team.map((m) => ({ id: m.id, fullName: m.fullName, roleLabel: ROLE_LABEL[m.role], phone: m.phone, active: m.active }))}
        numbers={ignored}
      />

      <p className="mt-4 text-sm text-subtle">
        Руководитель видит всё и подтверждает вход кодом из приложения. Менеджер видит и ведёт только свои сделки (и общие, пока идёт раздача); галочки «Видит все карточки Цеха / Продаж» открывают ему всю воронку — только смотреть. Отдел «Цех» ведёт все сделки, которые видит, и получает уведомления о заказах в воронке «Цех». Замерщик видит только свои замеры.
      </p>
    </div>
  );
}
