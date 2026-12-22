import "server-only";

export type ActionErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "invalid"
  | "conflict"
  | "guard"
  | "rate_limited"
  | "internal";

/** Ошибка, которую можно показать пользователю (сообщение заранее написано по-русски). */
export class AppError extends Error {
  constructor(
    public readonly code: ActionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = () => new AppError("not_found", "Не найдено или нет доступа.");
export const forbidden = () => new AppError("forbidden", "Недостаточно прав для этого действия.");
export const conflict = () =>
  new AppError("conflict", "Данные успели измениться — обновите страницу и повторите.");
export const rateLimited = () => new AppError("rate_limited", "Слишком много попыток. Подождите немного и повторите.");

// Стабильные ключи, которые бросают RPC и триггеры Postgres (raise exception '<ключ>').
// Всё, что не в списке, становится общим «Что-то пошло не так» — текст ошибки БД пользователю не уходит.
const DB_ERROR_MESSAGES: Record<string, { code: ActionErrorCode; message: string }> = {
  version_conflict: { code: "conflict", message: "Данные успели измениться — обновите страницу и повторите." },
  already_taken: { code: "conflict", message: "Сделку уже взял другой менеджер." },
  not_found: { code: "not_found", message: "Не найдено или нет доступа." },
  forbidden: { code: "forbidden", message: "Недостаточно прав для этого действия." },
  "guard:prepayment_required": { code: "guard", message: "Сначала внесите предоплату." },
  "guard:measurement_scheduled_required": { code: "guard", message: "Сначала назначьте замер." },
  "guard:measurement_done_required": { code: "guard", message: "Этап ставится, когда замерщик отметит «Замер выполнен»." },
  "guard:lost_reason_required": { code: "guard", message: "Укажите причину отказа." },
  "guard:offer_amount_required": { code: "guard", message: "Укажите сумму коммерческого предложения." },
  "guard:last_admin": { code: "guard", message: "Нельзя отключить или понизить последнего руководителя." },
  "guard:late_reason_required": { code: "guard", message: "Укажите причину: дата замера позже срока." },
  "guard:photo_required": { code: "guard", message: "Загрузите хотя бы одно фото бланка." },
  "guard:header_incomplete": { code: "guard", message: "Заполните все поля шапки бланка." },
  measurement_locked: { code: "guard", message: "Замер уже закрыт — изменить его нельзя." },
  "append_only": { code: "guard", message: "Эту запись нельзя изменить. Исправление — новой записью." },
  no_delete: { code: "guard", message: "Удалять нельзя — используйте архив." },
  "guard:chat_channel_unavailable": { code: "guard", message: "WhatsApp сейчас не подключён к CRM — сообщение не отправлено. Повторите через пару минут; если не проходит, сообщите руководителю." },
  "guard:chat_write_first_whatsapp_only": { code: "guard", message: "Написать первым можно только в WhatsApp." },
  "guard:chat_no_recipient": { code: "guard", message: "У клиента нет номера телефона — укажите его в карточке." },
  "guard:no_sipuni_ext": { code: "guard", message: "Чтобы звонить из CRM, руководитель должен указать ваш внутренний номер Sipuni (Управление → Телефония)." },
  "guard:ext_taken": { code: "guard", message: "Этот внутренний номер уже указан у другого сотрудника." },
  "guard:transfer_target": { code: "guard", message: "Выберите активного сотрудника — ему перейдут сделки." },
  "guard:transfer_same": { code: "guard", message: "Сделки уже у этого сотрудника." },
  "guard:team_actor": { code: "forbidden", message: "Недостаточно прав для этого действия." },
  "guard:team_self": { code: "guard", message: "Выберите коллегу — себе написать нельзя." },
  "guard:team_peer_inactive": { code: "guard", message: "Сотрудник отключён — написать ему нельзя." },
  "guard:team_chat_missing": { code: "not_found", message: "Чат не найден или вас в нём больше нет." },
  "guard:team_chat_archived": { code: "guard", message: "Группа закрыта — писать в неё нельзя." },
  "guard:team_admin_only": { code: "forbidden", message: "Группы создаёт и меняет руководитель." },
  "guard:team_members": { code: "guard", message: "Выберите хотя бы одного активного сотрудника." },
  "guard:team_not_author": { code: "forbidden", message: "Удалить можно только своё сообщение." },
  "guard:team_task_role": { code: "forbidden", message: "Задачи ставят руководитель и менеджеры." },
  "guard:team_task_assignees": { code: "guard", message: "Исполнитель — участник этого чата (руководитель или менеджер)." },
  "guard:team_message_immutable": { code: "guard", message: "Сообщение уже отправлено — изменить его нельзя." },
  "guard:deal_closed": { code: "guard", message: "Сделка закрыта — сначала откройте её снова." },
  "guard:system_stage": { code: "guard", message: "Системный этап нельзя убрать или перекодировать — на нём работает автоматика." },
  "guard:stage_has_deals": { code: "guard", message: "В этапе есть открытые сделки — сначала перенесите их." },
  "guard:invalid_stage": { code: "guard", message: "В этот этап сделку можно перевести только автоматически." },
  "guard:payment_in_future": { code: "guard", message: "Дата оплаты не может быть в будущем." },
  "guard:payment_too_old": { code: "guard", message: "Проверьте дату оплаты." },
  "guard:invalid_reversal": { code: "guard", message: "Это сторно невозможно." },
  "guard:invalid_payment_kind": { code: "guard", message: "Неверный вид платежа." },
  "guard:invalid_transition": { code: "guard", message: "Такой переход статуса замера невозможен." },
  "guard:measurement_exists": { code: "guard", message: "У сделки уже есть замер в работе." },
  "guard:not_a_measurer": { code: "guard", message: "Выберите замерщика из списка." },
  "guard:bad_schedule_time": { code: "guard", message: "Проверьте дату и время замера." },
  "guard:measurement_no_phone": { code: "guard", message: "У клиента нет телефона — укажите его в карточке клиента." },
  "guard:doors_required": { code: "guard", message: "Добавьте в бланк хотя бы одну дверь." },
  "guard:door_incomplete": { code: "guard", message: "У каждой двери укажите ширину, высоту и открывание." },
  "guard:cancel_reason_required": { code: "guard", message: "Укажите причину отмены." },
  "guard:receipt_payment": { code: "guard", message: "Чек прикрепляется к оплате этой сделки." },
  "guard:door_file_measurement": { code: "guard", message: "Фото двери прикрепляется к замеру этой сделки." },
  "guard:merge_same_client": { code: "guard", message: "Этот номер уже есть у этого клиента." },
  "guard:merge_internal": { code: "guard", message: "Это номер сотрудника или из списка «Не клиенты» — добавить его клиенту нельзя." },
  "guard:merge_changed": { code: "conflict", message: "Пока вы смотрели, сделки по этому номеру изменились. Проверьте ещё раз." },
  "guard:merge_has_payments": { code: "guard", message: "У сделки по этому номеру есть оплаты — объединить нельзя. Обратитесь к руководителю." },
  "guard:merge_has_measurement": { code: "guard", message: "У сделки по этому номеру есть замер или дозаказ — объединить нельзя. Обратитесь к руководителю." },
  "guard:merge_too_many_phones": { code: "guard", message: "У клиента уже 10 номеров — больше добавить нельзя." },
  // ERP
  "guard:payroll_closed": { code: "guard", message: "Месяц уже закрыт: расчётный лист сформирован. Сначала аннулируйте его." },
  "guard:payroll_order": { code: "guard", message: "Сначала закройте предыдущий месяц этого сотрудника." },
  "guard:payroll_later_closed": { code: "guard", message: "Уже закрыт более поздний месяц — сначала аннулируйте его." },
  "guard:payroll_future": { code: "guard", message: "Закрыть можно только закончившийся месяц." },
  "guard:no_compensation": { code: "guard", message: "Сначала укажите оклад и процент сотрудника." },
  "guard:immutable": { code: "guard", message: "Эту запись уже нельзя изменить." },
  "guard:quote_seq": { code: "conflict", message: "Пока вы составляли КП, появилось другое. Попробуйте ещё раз." },
  "guard:quote_file": { code: "guard", message: "Это файл коммерческого предложения — его нельзя удалить или переподписать." },
  "guard:quote_total": { code: "guard", message: "Сумма КП не сходится с позициями. Обновите страницу и повторите." },
  "guard:merge_has_quote": { code: "guard", message: "По одной из сделок уже составлено КП — такие сделки не объединяются." },
  "guard:payslip_not_last": { code: "guard", message: "Аннулировать можно только последний закрытый месяц сотрудника." },
  "guard:advance_deducted": { code: "guard", message: "Этот аванс уже удержан в закрытом месяце — сторнировать нельзя." },
  "guard:expense_date": { code: "guard", message: "Проверьте дату расхода." },
  "guard:part_date": { code: "guard", message: "Проверьте дату установки детали." },
};

/** Ошибка Postgres/PostgREST → AppError. Ищем наш ключ в начале сообщения. */
export function mapDbError(e: { code?: string; message?: string } | null | undefined): AppError {
  const msg = (e?.message ?? "").trim();
  const key = Object.keys(DB_ERROR_MESSAGES).find((k) => msg === k || msg.startsWith(`${k}:`) || msg.startsWith(`${k} `));
  if (key) {
    const m = DB_ERROR_MESSAGES[key]!;
    return new AppError(m.code, m.message);
  }
  if (e?.code === "23505") return new AppError("conflict", "Такая запись уже есть.");
  if (e?.code === "23514" || e?.code === "22P02" || e?.code === "22023") return new AppError("invalid", "Проверьте введённые данные.");
  if (e?.code === "42501") return new AppError("forbidden", "Недостаточно прав для этого действия.");
  return new AppError("internal", "Что-то пошло не так. Попробуйте ещё раз.");
}
