import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { BreakdownSection, type BreakdownRow } from "@/components/erp/breakdown-table";
import { EmployeeSelect } from "@/components/erp/employee-select";
import { dateRu } from "@/components/erp/format";
import { ErpHeader } from "@/components/erp/page-header";
import { PeriodPills } from "@/components/erp/period-pills";
import { StatTile } from "@/components/reports/stat-tile";
import { DOOR_KIND_LABEL, DOOR_KINDS, type DoorKind } from "@/lib/domain/erp";
import { resolvePeriod, type Period } from "@/lib/domain/periods";
import { count, money } from "@/lib/reports/format";
import { requireRole } from "@/lib/server/auth";
import { breakdown, listEmployees, type Breakdown } from "@/lib/server/dal/erp";
import { appOrigin } from "@/lib/server/env";
import { AppError } from "@/lib/server/errors";

export const metadata: Metadata = { title: "Расшифровка" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const KIND_LABEL = { prepayment: "Предоплата", balance: "Доплата", refund: "Возврат клиенту", reversal: "Отмена оплаты" } as const;
const METHOD_LABEL = { cash: "наличные", kaspi: "Kaspi", card: "карта", bank_transfer: "перевод", other: "другое" } as const;
const VIA_LABEL: Record<string, string> = {
  rotation: "по кругу",
  queue: "из очереди (ночная заявка)",
  call: "взял звонок",
  manual: "назначен вручную",
  history: "до 21.11 (перенос)",
};

/** Параметры периода для ссылок со страницы (как их понимает resolvePeriod). */
function periodQuery(p: Period): string {
  return p.key === "custom" ? `p=custom&from=${p.fromDate}&to=${p.toDate}` : `p=${p.key}`;
}

function doorsDetail(doors: number, byKind: Record<string, number>): string {
  const kinds = DOOR_KINDS.flatMap((k) => {
    const n = byKind[k] ?? 0;
    return n > 0 ? [`${DOOR_KIND_LABEL[k as DoorKind].toLowerCase()} ${count(n)}`] : [];
  });
  return `${count(doors)} дв.${kinds.length ? ` · ${kinds.join(", ")}` : ""}`;
}

/**
 * Расшифровка цифр (руководитель): из каких сделок, оплат и заявок сложились «Поступления», «Успешные сделки», лиды —
 * по сотруднику или по всей компании за период. У каждой строки — ссылка на сделку в CRM. Итоги совпадают с «Финансами»
 * и планами в KPI (те же правила в базе, сверяет тест 034).
 */
export default async function BreakdownPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("admin");
  const sp = await searchParams;
  const param = (k: string) => (typeof sp[k] === "string" && (sp[k] as string).length <= 100 ? (sp[k] as string) : null);
  const period = resolvePeriod({ p: param("p") ?? "month", from: param("from"), to: param("to") });
  const empParam = param("emp");
  const emp = empParam && z.uuid().safeParse(empParam).success ? empParam : null;
  if (empParam && !emp) notFound();

  let b: Breakdown;
  try {
    b = await breakdown(user, emp, period.fromDate, period.toDate);
  } catch (e) {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  }
  const employees = (await listEmployees(user)).filter((e) => e.team === "sales");
  const options = employees.map((e) => ({ id: e.id, name: e.name }));
  if (b.employee && !options.some((o) => o.id === b.employee?.id)) options.push({ id: b.employee.id, name: `${b.employee.name} (отключён)` });
  const crm = appOrigin();
  const company = b.employee === null;
  const pq = periodQuery(period);

  const wonRows: BreakdownRow[] = b.won.rows.map((r) => ({
    key: `w${r.number}`,
    date: r.date,
    number: r.number,
    client: r.client,
    owner: r.owner,
    ownerNow: r.owner_now,
    detail: doorsDetail(r.doors, r.by_kind),
    value: r.amount !== null ? money(r.amount) : <span className="font-normal text-warning">сумма не указана</span>,
  }));
  const cashRows: BreakdownRow[] = b.cash.rows.map((r) => ({
    key: r.id,
    date: r.date,
    number: r.number,
    client: r.client,
    owner: r.owner,
    ownerNow: r.owner_now,
    detail: `${KIND_LABEL[r.kind]} · ${METHOD_LABEL[r.method]}`,
    value: <span className={r.amount < 0 ? "text-danger" : undefined}>{money(r.amount)}</span>,
  }));
  const excludedRows: BreakdownRow[] = b.excluded.rows.map((r) => ({
    key: r.id,
    date: r.date,
    number: r.number,
    client: r.client,
    owner: r.owner,
    muted: true,
    detail:
      r.kind === "reversal"
        ? `Отмена оплаты от ${r.reverses_paid_on ? dateRu(r.reverses_paid_on) : "—"}${r.reason ? ` · «${r.reason}»` : ""}`
        : `${KIND_LABEL[r.kind]} — отменена ${r.reversed_on ? dateRu(r.reversed_on) : ""} как ошибочная${r.reason ? ` · «${r.reason}»` : ""}`,
    value: money(r.amount),
  }));
  const leadRows: BreakdownRow[] = b.leads.rows.map((r, i) => ({
    key: `l${i}-${r.number}`,
    date: r.date,
    time: r.time,
    number: r.number,
    client: r.client,
    owner: r.owner,
    detail: VIA_LABEL[r.via] ?? r.via,
  }));
  const prepaidRows: BreakdownRow[] = b.prepaid.rows.map((r) => ({
    key: `p${r.number}`,
    date: r.date,
    number: r.number,
    client: r.client,
    owner: r.owner,
    ownerNow: r.owner_now,
    value: money(r.net),
  }));

  return (
    <div className="mx-auto max-w-6xl">
      <Link href={`/?${pq}`} className="mb-3 inline-block text-sm text-muted hover:text-ink">
        ← Финансы
      </Link>
      <ErpHeader eyebrow="Расшифровка" title={company ? "Вся компания" : (b.employee?.name ?? "")}>
        <EmployeeSelect value={emp} options={options} />
      </ErpHeader>
      <PeriodPills period={{ key: period.key, fromDate: period.fromDate, toDate: period.toDate, label: period.label }} />

      <h2 className="sr-only">Итоги периода</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          title="Поступления"
          value={money(b.cash.total)}
          tone={b.cash.total < 0 ? "danger" : "success"}
          sub={`${count(b.cash.count)} оплат${b.cash.refunds > 0 ? ` · возвраты ${money(b.cash.refunds)}` : ""}`}
          href="#cash"
        />
        <StatTile title="Успешные сделки" value={money(b.won.amount)} sub={`${count(b.won.count)} сделок · ${count(b.won.doors)} дверей`} href="#won" />
        <StatTile title="Полученные лиды" value={count(b.leads.count)} sub="новые заявки, без повторных клиентов" href="#leads" />
        <StatTile title="Лиды с предоплатой" value={count(b.prepaid.count)} sub="первая предоплата — в этом периоде" href="#prepaid" />
      </div>
      <p className="mt-3 text-xs text-subtle">
        Нажмите на цифру — откроется список, из которого она сложилась. Номер сделки открывает её в CRM в новой вкладке. Цифры те же, что в «Финансах» и в планах KPI за этот период. Оплата и успешная сделка засчитаны тому, кто вёл сделку в тот день: если сделку потом передали, под номером написано, у кого она сейчас.
      </p>

      <div className="mt-4 space-y-4">
        <BreakdownSection
          id="cash"
          eyebrow="Поступления"
          title="Оплаты по сделкам"
          total={
            <>
              Итого: <span className="font-semibold text-ink">{money(b.cash.total)}</span>
            </>
          }
          how="Оплаты, внесённые в сделки, — по дате оплаты. Возврат клиенту — минусом. Ошибочно внесённые и отменённые в CRM оплаты не считаются (они ниже, в «Не считаются»)."
          rows={cashRows}
          crm={crm}
          showOwner={company}
          dateLabel="Дата оплаты"
          detailLabel="Вид · способ"
          footer={money(b.cash.total)}
          shown={b.cash.rows.length}
          all={b.cash.count}
          empty="Оплат за период нет"
        />
        {b.excluded.count > 0 ? (
          <BreakdownSection
            id="excluded"
            eyebrow="Не считаются"
            title="Ошибочные оплаты и их отмены"
            how="Оплата, внесённая по ошибке и отменённая в CRM, не считается ни в своём месяце, ни в месяце отмены — как будто её не было. Здесь — те, что попали в этот период по дате."
            rows={excludedRows}
            crm={crm}
            showOwner={company}
            detailLabel="Что это"
            shown={b.excluded.rows.length}
            all={b.excluded.count}
            empty=""
          />
        ) : null}
        <BreakdownSection
          id="won"
          eyebrow="Успешные сделки"
          title={`Сделки «Успешно» · ${count(b.won.count)}`}
          total={
            <>
              Итого: <span className="font-semibold text-ink">{money(b.won.amount)}</span> · {count(b.won.doors)} дв.
            </>
          }
          how={
            <>
              Сделки, переведённые в «Успешно» за период (дата — когда закрыта). Сумма — «Сумма сделки» из карточки. Двери — по выполненному замеру, без замера — по пожеланиям клиента, иначе — «Кол-во дверей» в карточке.
              {b.won.no_amount > 0 ? <span className="text-warning"> У {count(b.won.no_amount)} сделок сумма не указана — в итог они не вошли.</span> : null}
            </>
          }
          rows={wonRows}
          crm={crm}
          showOwner={company}
          dateLabel="Закрыта"
          detailLabel="Двери"
          footer={money(b.won.amount)}
          shown={b.won.rows.length}
          all={b.won.count}
          empty="Успешных сделок за период нет"
        />
        <BreakdownSection
          id="leads"
          eyebrow="Полученные лиды"
          title={`Новые заявки · ${count(b.leads.count)}`}
          how="Новые заявки, доставшиеся менеджеру за период: по кругу, из очереди, по звонку или назначенные вручную. Повторный клиент, вернувшийся к своему менеджеру, не считается."
          rows={leadRows}
          crm={crm}
          showOwner={company}
          dateLabel="Получена"
          detailLabel="Как досталась"
          valueLabel={null}
          shown={b.leads.rows.length}
          all={b.leads.count}
          empty="Новых заявок за период нет"
        />
        <BreakdownSection
          id="prepaid"
          eyebrow="Лиды с предоплатой"
          title={`Сделки с первой предоплатой · ${count(b.prepaid.count)}`}
          how="Сделки, по которым первая предоплата пришла в этот период и клиенту не вернули всё. Справа — сколько оплачено по сделке всего, за вычетом возвратов. Ошибочные оплаты не считаются."
          rows={prepaidRows}
          crm={crm}
          showOwner={company}
          dateLabel="Первая предоплата"
          valueLabel="Оплачено всего"
          shown={b.prepaid.rows.length}
          all={b.prepaid.count}
          empty="Сделок с первой предоплатой за период нет"
        />
      </div>
    </div>
  );
}
