import { describe, expect, it } from "vitest";
import {
  canAdmin,
  canContact,
  canDeal,
  canMeasurement,
  canTask,
  effectiveRole,
  seesMoney,
  type Actor,
  type DealAction,
  type DealFacts,
} from "@/lib/domain/policy";

const admin: Actor = { id: "a1", role: "admin", aal: "aal2" };
const adminNoMfa: Actor = { id: "a1", role: "admin", aal: "aal1" };
const manager: Actor = { id: "m1", role: "manager", aal: "aal1" };
const otherManager: Actor = { id: "m2", role: "manager", aal: "aal1" };
const measurer: Actor = { id: "z1", role: "measurer", aal: "aal1" };

const openDeal: DealFacts = { owner_id: "m1", status: "open", has_prepayment: true, archived: false };
const unassigned: DealFacts = { owner_id: null, status: "open", has_prepayment: false, archived: false };
const wonDeal: DealFacts = { owner_id: "m1", status: "won", has_prepayment: true, archived: false };

const ALL_DEAL_ACTIONS: DealAction[] = [
  "view", "edit", "edit_card", "take", "reassign", "move_stage", "reopen", "archive", "add_note", "add_task", "upload",
  "record_payment", "reverse_payment", "record_refund", "create_measurement", "schedule_measurement",
  "cancel_measurement", "send_message", "edit_amount_after_prepayment",
];

describe("руководитель без MFA", () => {
  it("не имеет никаких прав", () => {
    expect(effectiveRole(adminNoMfa)).toBeNull();
    for (const a of ALL_DEAL_ACTIONS) expect(canDeal(adminNoMfa, a, openDeal)).toBe(false);
    expect(canAdmin(adminNoMfa)).toBe(false);
    expect(canContact(adminNoMfa, "view")).toBe(false);
  });
});

describe("сделки", () => {
  it("менеджер ведёт только свои сделки (решение заказчика от 06.11)", () => {
    for (const a of ["view", "edit", "move_stage", "add_note", "send_message", "record_payment", "schedule_measurement"] as const) {
      expect(canDeal(manager, a, openDeal)).toBe(true);
    }
    // чужую он видит, только если она общая или без ответственного — и тогда может лишь посмотреть и взять
    for (const a of ["edit", "edit_card", "move_stage", "add_note", "add_task", "upload", "send_message", "record_payment", "schedule_measurement", "reassign"] as const) {
      expect(canDeal(otherManager, a, { ...openDeal, shared: true })).toBe(false);
    }
    expect(canDeal(otherManager, "view", { ...openDeal, shared: true })).toBe(true);
    expect(canDeal(otherManager, "take", { ...openDeal, shared: true })).toBe(true);
  });
  it("без ответственного: посмотреть, взять или ответить в чат (ответивший становится ответственным)", () => {
    expect(canDeal(manager, "take", unassigned)).toBe(true);
    expect(canDeal(manager, "send_message", unassigned)).toBe(true);
    for (const a of ["edit", "move_stage", "record_payment", "add_note"] as const) expect(canDeal(manager, a, unassigned)).toBe(false);
    expect(canDeal(admin, "move_stage", unassigned)).toBe(true);
  });
  it("цех ведёт все сделки, но без прав руководителя и без денег", () => {
    const workshop: Actor = { ...otherManager, team: "workshop" };
    for (const a of ["edit", "edit_card", "move_stage", "add_note", "upload"] as const) expect(canDeal(workshop, a, openDeal)).toBe(true);
    for (const a of ["reassign", "archive", "record_refund", "reverse_payment"] as const) expect(canDeal(workshop, a, openDeal)).toBe(false);
    // цены от цеха скрыты (16.11): ни суммы, ни оплат, ни доп. заказов с суммами — даже с галочкой «Может сторнировать»
    for (const a of ["edit_money", "record_payment", "reverse_payment", "edit_amount_after_prepayment"] as const) {
      expect(canDeal({ ...workshop, canReversePayments: true }, a, openDeal)).toBe(false);
    }
  });
  it("деньги видят руководитель и менеджеры продаж, но не цех и не замерщик", () => {
    expect(seesMoney(admin)).toBe(true);
    expect(seesMoney(adminNoMfa)).toBe(false);
    expect(seesMoney(manager)).toBe(true);
    expect(seesMoney({ ...manager, team: "sales" })).toBe(true);
    expect(seesMoney({ ...manager, team: "workshop" })).toBe(false);
    expect(seesMoney(measurer)).toBe(false);
    // менеджер продаж меняет сумму и доп. заказы своей сделки, доп. заказ — и по закрытой
    expect(canDeal(manager, "edit_money", { ...openDeal, owner_id: manager.id })).toBe(true);
    expect(canDeal(manager, "edit_money", { ...openDeal, owner_id: manager.id, status: "won" })).toBe(true);
    expect(canDeal(manager, "edit_money", { ...openDeal, owner_id: otherManager.id })).toBe(false);
  });
  it("только руководитель: сторно, возврат, архив, правка суммы после предоплаты, повторное открытие", () => {
    for (const a of ["reverse_payment", "record_refund", "archive", "edit_amount_after_prepayment"] as const) {
      expect(canDeal(manager, a, openDeal)).toBe(false);
      expect(canDeal(admin, a, openDeal)).toBe(true);
    }
    expect(canDeal(manager, "reopen", wonDeal)).toBe(false);
    expect(canDeal(admin, "reopen", wonDeal)).toBe(true);
    expect(canDeal(admin, "reopen", openDeal)).toBe(false);
  });
  it("сторно — и сотруднику с галочкой «Может сторнировать оплаты», в своих сделках; возврат и архив — нет", () => {
    const trusted: Actor = { ...manager, canReversePayments: true };
    for (const d of [openDeal, wonDeal]) expect(canDeal(trusted, "reverse_payment", d)).toBe(true);
    expect(canDeal({ ...otherManager, canReversePayments: true }, "reverse_payment", { ...openDeal, shared: true })).toBe(false);
    expect(canDeal(trusted, "reverse_payment", { ...openDeal, archived: true })).toBe(false);
    for (const a of ["record_refund", "archive", "edit_amount_after_prepayment"] as const) expect(canDeal(trusted, a, openDeal)).toBe(false);
    expect(canDeal({ ...measurer, canReversePayments: true }, "reverse_payment", openDeal)).toBe(false);
    expect(canDeal({ ...adminNoMfa, canReversePayments: true }, "reverse_payment", openDeal)).toBe(false);
  });
  it("«Взять эту сделку» — открытую без ответственного или общую (свою общую — оставить за собой)", () => {
    expect(canDeal(manager, "take", unassigned)).toBe(true);
    expect(canDeal(manager, "take", openDeal)).toBe(false);
    expect(canDeal(manager, "take", { ...openDeal, shared: true })).toBe(true);
    expect(canDeal(otherManager, "take", { ...openDeal, shared: true })).toBe(true);
    expect(canDeal(otherManager, "take", { ...wonDeal, shared: true })).toBe(false);
    expect(canDeal(otherManager, "take", { ...unassigned, archived: true })).toBe(false);
  });
  it("сменить ответственного может только руководитель", () => {
    expect(canDeal(manager, "reassign", openDeal)).toBe(false);
    expect(canDeal(otherManager, "reassign", openDeal)).toBe(false);
    expect(canDeal(admin, "reassign", openDeal)).toBe(true);
    expect(canDeal(admin, "reassign", wonDeal)).toBe(false);
  });
  it("закрытая сделка: менеджер не правит, доплату вносит только руководитель", () => {
    expect(canDeal(manager, "edit", wonDeal)).toBe(false);
    expect(canDeal(manager, "record_payment", wonDeal)).toBe(false);
    expect(canDeal(admin, "record_payment", wonDeal)).toBe(true);
    expect(canDeal(manager, "add_note", wonDeal)).toBe(true);
  });
  it("закрытая сделка: файлы, имя, название и номер договора менять можно", () => {
    expect(canDeal(manager, "upload", wonDeal)).toBe(true);
    expect(canDeal(manager, "edit_card", wonDeal)).toBe(true);
    expect(canDeal(otherManager, "edit_card", wonDeal)).toBe(false);
    expect(canDeal(manager, "edit_card", { ...wonDeal, archived: true })).toBe(false);
    expect(canDeal(measurer, "upload", openDeal)).toBe(false);
  });
  it("архивная сделка — только просмотр", () => {
    const archived = { ...openDeal, archived: true };
    expect(canDeal(admin, "view", archived)).toBe(true);
    expect(canDeal(admin, "edit", archived)).toBe(false);
  });
  it("замерщик не видит сделок", () => {
    for (const a of ALL_DEAL_ACTIONS) expect(canDeal(measurer, a, openDeal)).toBe(false);
  });
});

describe("замеры", () => {
  const own = { measurer_id: "z1", status: "scheduled" as const };
  const pending = { measurer_id: null, status: "pending" as const };
  const done = { measurer_id: "z1", status: "done" as const };

  it("замерщик: только свой назначенный визит", () => {
    expect(canMeasurement(measurer, "view", own)).toBe(true);
    expect(canMeasurement(measurer, "edit_header", own)).toBe(true);
    expect(canMeasurement(measurer, "complete", own)).toBe(true);
    expect(canMeasurement(measurer, "view", { ...own, measurer_id: "z2" })).toBe(false);
    expect(canMeasurement(measurer, "view", pending)).toBe(false);
    expect(canMeasurement(measurer, "schedule", own)).toBe(false);
  });
  it("выполненный замер заморожен", () => {
    expect(canMeasurement(admin, "edit_header", done)).toBe(false);
    expect(canMeasurement(measurer, "upload", done)).toBe(false);
    expect(canMeasurement(manager, "view", done)).toBe(true);
  });
  it("менеджер назначает, но «Выполнен» ставит замерщик или руководитель", () => {
    expect(canMeasurement(manager, "schedule", pending)).toBe(true);
    expect(canMeasurement(manager, "complete", own)).toBe(false);
    expect(canMeasurement(admin, "complete", own)).toBe(true);
  });
});

describe("контакты и задачи", () => {
  it("контакты: архив и склейка — только руководитель", () => {
    expect(canContact(manager, "edit")).toBe(true);
    expect(canContact(manager, "archive")).toBe(false);
    expect(canContact(admin, "merge")).toBe(true);
    expect(canContact(measurer, "view")).toBe(false);
  });
  it("задачи", () => {
    expect(canTask(manager, "complete", { assignee_id: "m2", status: "open" })).toBe(true);
    expect(canTask(manager, "reopen", { assignee_id: "m2", status: "done" })).toBe(true);
    expect(canTask(measurer, "complete", { assignee_id: "z1", status: "open" })).toBe(true);
    expect(canTask(measurer, "complete", { assignee_id: "m2", status: "open" })).toBe(false);
  });
});
