// Политика доступа: КТО может сделать действие. Чистые функции без обращения к базе.
// Используются на сервере как обязательная проверка (после загрузки объекта через RLS),
// а в интерфейсе — только чтобы скрыть кнопки (никогда как единственная защита).
// Что допустимо по данным (переходы статусов, неизменяемость) — проверяет Postgres.

export type Role = "admin" | "manager" | "measurer";
export type Aal = "aal1" | "aal2";
/**
 * canReversePayments — галочка «Может сторнировать оплаты» в «Команде» (руководитель может и без неё).
 * team — «Продажи» или «Цех»: цех видит и ведёт все сделки, как руководитель (кроме прав руководителя).
 */
export type Actor = { id: string; role: Role; aal: Aal; canReversePayments?: boolean; team?: "sales" | "workshop" };

export type DealStatus = "open" | "won" | "lost";
export type MeasurementStatus = "pending" | "scheduled" | "done" | "cancelled";
export type TaskStatus = "open" | "done" | "cancelled";

/** Руководитель без второго фактора (aal1) не получает никаких прав. */
export function effectiveRole(actor: Pick<Actor, "role" | "aal">): Role | null {
  if (actor.role === "admin" && actor.aal !== "aal2") return null;
  return actor.role;
}

const isStaff = (r: Role | null): r is "admin" | "manager" => r === "admin" || r === "manager";

// ── Сделки ──
export type DealAction =
  | "view"
  | "edit"
  | "edit_card"
  | "take"
  | "reassign"
  | "move_stage"
  | "reopen"
  | "archive"
  | "add_note"
  | "add_task"
  | "upload"
  | "record_payment"
  | "reverse_payment"
  | "record_refund"
  | "create_measurement"
  | "schedule_measurement"
  | "cancel_measurement"
  | "send_message"
  | "edit_money"
  | "edit_amount_after_prepayment";

/** shared — общая сделка (была до раздачи 06.11): видна всем менеджерам, пока кто-нибудь её не возьмёт. */
export type DealFacts = { owner_id: string | null; status: DealStatus; has_prepayment: boolean; archived: boolean; shared?: boolean };

/**
 * Видит ли сотрудник деньги: суммы сделок, оплаты, доп. заказы, аналитику продаж. Цех (решение заказчика 16.11) — нет:
 * ему нужны сделки и замеры, но не цены. Руководитель и менеджеры продаж — да.
 */
export function seesMoney(actor: Pick<Actor, "role" | "aal" | "team">): boolean {
  const role = effectiveRole(actor);
  return role === "admin" || (role === "manager" && actor.team !== "workshop");
}

/** Действия с деньгами: цеху недоступны, даже если сделку он ведёт. */
const MONEY_ACTIONS: ReadonlySet<DealAction> = new Set(["edit_money", "record_payment", "reverse_payment", "record_refund", "edit_amount_after_prepayment"]);

/** Ведёт ли сотрудник эту сделку: руководитель и цех — все; менеджер — только свои. */
function leads(actor: Actor, role: "admin" | "manager", deal: DealFacts): boolean {
  return role === "admin" || actor.team === "workshop" || (deal.owner_id !== null && deal.owner_id === actor.id);
}

export function canDeal(actor: Actor, action: DealAction, deal: DealFacts): boolean {
  const role = effectiveRole(actor);
  if (!isStaff(role)) return false;
  const isAdmin = role === "admin";
  if (deal.archived && action !== "view") return false;
  const open = deal.status === "open";

  // видимость решает база (RLS): если сделку загрузили — её можно смотреть
  if (action === "view") return true;
  // «Взять эту сделку»: без ответственного или общая (своя общая — закрепить за собой)
  if (action === "take") return open && (deal.owner_id === null || deal.shared === true);
  // чужую (общую или без ответственного) менеджер только смотрит и берёт; ответить в чат сделки без ответственного
  // можно — ответивший становится ответственным («Кто первым ответил»)
  if (!leads(actor, role, deal)) return action === "send_message" && open && deal.owner_id === null;
  if (MONEY_ACTIONS.has(action) && !seesMoney(actor)) return false;

  switch (action) {
    case "add_note":
    case "add_task":
    case "send_message":
    // файлы, имя клиента, название и номер договора — и после закрытия: договор часто вписывают уже по удачной сделке
    case "upload":
    case "edit_card":
    // деньги сделки: сумма и процент предоплаты (ещё нужно «edit»), доп. заказы с суммами — и по закрытой сделке
    case "edit_money":
      return true;
    case "reopen":
      return isAdmin && deal.status !== "open";
    case "reverse_payment":
      return isAdmin || actor.canReversePayments === true;
    case "archive":
    case "record_refund":
    case "edit_amount_after_prepayment":
      return isAdmin;
    case "reassign":
      // сменить ответственного — только руководитель (менеджер свою сделку никому не передаёт)
      return isAdmin && open;
    case "record_payment":
      // доплата после «Завершено» — только руководитель
      return deal.status === "open" || (isAdmin && deal.status === "won");
    case "edit":
    case "move_stage":
    case "create_measurement":
    case "schedule_measurement":
    case "cancel_measurement":
      return deal.status === "open";
  }
}

// ── Замеры ──
export type MeasurementAction = "view" | "schedule" | "cancel" | "edit_header" | "upload" | "complete";
export type MeasurementFacts = { measurer_id: string | null; status: MeasurementStatus };

export function canMeasurement(actor: Actor, action: MeasurementAction, m: MeasurementFacts): boolean {
  const role = effectiveRole(actor);
  if (role === null) return false;
  const active = m.status === "pending" || m.status === "scheduled";
  const ownVisit = role === "measurer" && m.measurer_id === actor.id;

  switch (action) {
    case "view":
      return isStaff(role) || (ownVisit && m.status !== "pending");
    case "schedule":
    case "cancel":
      return isStaff(role) && active;
    case "edit_header":
    case "upload":
      return (isStaff(role) && active) || (ownVisit && m.status === "scheduled");
    case "complete":
      // отметить «Замер выполнен» может назначенный замерщик или руководитель
      return (ownVisit && m.status === "scheduled") || (role === "admin" && active);
  }
}

// ── Контакты ──
export type ContactAction = "view" | "edit" | "archive" | "merge";

export function canContact(actor: Actor, action: ContactAction): boolean {
  const role = effectiveRole(actor);
  if (!isStaff(role)) return false;
  return action === "view" || action === "edit" ? true : role === "admin";
}

// ── Задачи ──
export type TaskAction = "edit" | "complete" | "cancel" | "reopen";
export type TaskFacts = { assignee_id: string; status: TaskStatus };

export function canTask(actor: Actor, action: TaskAction, t: TaskFacts): boolean {
  const role = effectiveRole(actor);
  if (role === null) return false;
  if (role === "measurer") return action === "complete" && t.assignee_id === actor.id && t.status === "open";
  if (action === "reopen") return t.status !== "open";
  return t.status === "open";
}

// ── Администрирование ──
export function canAdmin(actor: Actor): boolean {
  return effectiveRole(actor) === "admin";
}

export function homeFor(role: Role): "/" | "/m" {
  return role === "measurer" ? "/m" : "/";
}
