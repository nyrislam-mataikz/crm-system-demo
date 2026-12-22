"use client";

import { useMemo, useState, useTransition } from "react";
import { archiveTeamGroupAction, createTeamGroupAction, createTeamTaskAction, openTeamDirectAction, updateTeamGroupAction } from "@/app/(crm)/team/actions";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { addDays, bizToday, toBizParts } from "@/lib/domain/dates";
import type { Role } from "@/lib/domain/policy";

export type TeamPerson = { id: string; name: string; role: Role };

export const TEAM_ROLE_LABEL: Record<Role, string> = { admin: "Руководитель", manager: "Менеджер", measurer: "Замерщик" };

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "•";
}

export function PersonAvatar({ name, group = false, className }: { name: string; group?: boolean; className?: string }) {
  return (
    <span
      className={cn("inline-flex size-10 shrink-0 items-center justify-center rounded-pill text-sm font-bold", group ? "bg-sunken text-muted" : "bg-accent-soft text-accent", className)}
      aria-hidden="true"
    >
      {group ? "👥" : initials(name)}
    </span>
  );
}

function matches(p: TeamPerson, q: string): boolean {
  return !q || p.name.toLowerCase().includes(q.toLowerCase());
}

function ErrorLine({ error }: { error: string | null }) {
  return error ? (
    <p className="mb-3 text-sm text-danger" role="alert">
      {error}
    </p>
  ) : null;
}

/** Написать коллеге: список сотрудников → личный чат. */
export function NewChatDialog({ open, onClose, people, meId, onOpened }: { open: boolean; onClose: () => void; people: TeamPerson[]; meId: string; onOpened: (chatId: string) => void }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [pending, start] = useTransition();
  const list = people.filter((p) => p.id !== meId && matches(p, q));
  return (
    <Dialog open={open} onClose={onClose} title="Написать коллеге">
      <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Имя сотрудника" aria-label="Поиск сотрудника" className="mb-3" autoFocus />
      <ul className="-mx-2 max-h-[50dvh] overflow-y-auto">
        {list.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const r = await openTeamDirectAction({ userId: p.id });
                  if (!r.ok) toast.show(r.message, "error");
                  else {
                    onOpened(r.data.chatId);
                    onClose();
                  }
                })
              }
              className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-sunken disabled:opacity-60"
            >
              <PersonAvatar name={p.name} className="size-9" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.name}</span>
                <span className="block text-xs text-subtle">{TEAM_ROLE_LABEL[p.role]}</span>
              </span>
            </button>
          </li>
        ))}
        {list.length === 0 ? <li className="px-2 py-4 text-sm text-subtle">Никого не нашли.</li> : null}
      </ul>
    </Dialog>
  );
}

/** Отметки сотрудников (группа, задача): поиск, «Выбрать всех». */
function PeopleChecklist({
  people,
  selected,
  onChange,
  idPrefix,
  disabledIds = [],
}: {
  people: TeamPerson[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  idPrefix: string;
  disabledIds?: string[];
}) {
  const [q, setQ] = useState("");
  const list = people.filter((p) => matches(p, q));
  const allSelected = list.length > 0 && list.every((p) => selected.has(p.id));
  return (
    <div>
      {people.length > 6 ? <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск" aria-label="Поиск сотрудника" className="mb-2" /> : null}
      <div className="mb-1 flex justify-end">
        <button
          type="button"
          className="text-sm font-medium text-accent hover:underline"
          onClick={() => {
            const next = new Set(selected);
            for (const p of list) {
              if (disabledIds.includes(p.id)) continue;
              if (allSelected) next.delete(p.id);
              else next.add(p.id);
            }
            onChange(next);
          }}
        >
          {allSelected ? "Снять всех" : "Выбрать всех"}
        </button>
      </div>
      <ul className="max-h-[36dvh] space-y-0.5 overflow-y-auto rounded-md border border-rule p-1">
        {list.map((p) => {
          const id = `${idPrefix}-${p.id}`;
          const disabled = disabledIds.includes(p.id);
          return (
            <li key={p.id}>
              <label htmlFor={id} className={cn("flex items-center gap-3 rounded-md px-2 py-1.5", disabled ? "opacity-60" : "cursor-pointer hover:bg-sunken")}>
                <input
                  id={id}
                  type="checkbox"
                  className="size-5 accent-[var(--accent)]"
                  checked={selected.has(p.id)}
                  disabled={disabled}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(p.id);
                    else next.delete(p.id);
                    onChange(next);
                  }}
                />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <span className="text-xs text-subtle">{TEAM_ROLE_LABEL[p.role]}</span>
              </label>
            </li>
          );
        })}
        {list.length === 0 ? <li className="px-2 py-3 text-sm text-subtle">Никого не нашли.</li> : null}
      </ul>
    </div>
  );
}

/** Группа (руководитель): создать или изменить название и состав; закрыть группу. */
export function GroupDialog({
  open,
  onClose,
  people,
  meId,
  group,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  people: TeamPerson[];
  meId: string;
  /** нет — новая группа; members — нынешние участники (в том числе отключённые: их можно убрать) */
  group: { id: string; title: string; members: TeamPerson[] } | null;
  onSaved: (chatId: string | null) => void;
}) {
  const toast = useToast();
  const [title, setTitle] = useState(group?.title ?? "");
  const [members, setMembers] = useState<Set<string>>(() => new Set(group ? group.members.map((m) => m.id) : [meId]));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // добавить можно только активных; отключённый участник виден в списке, чтобы его убрать
  const shown = useMemo(() => {
    const active = new Set(people.map((p) => p.id));
    const gone = (group?.members ?? []).filter((m) => !active.has(m.id)).map((m) => ({ ...m, name: `${m.name} (отключён)` }));
    return [...people, ...gone];
  }, [people, group]);

  return (
    <Dialog open={open} onClose={onClose} title={group ? "Группа" : "Новая группа"}>
      <Field label="Название" htmlFor="team-group-title">
        <Input id="team-group-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Например: Продажи, Цех, Замерщики" required />
      </Field>
      <Field label={`Участники: ${members.size}`} htmlFor="team-group-members">
        <PeopleChecklist people={shown} selected={members} onChange={setMembers} idPrefix="team-group-member" />
      </Field>
      <ErrorLine error={error} />
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onClose}>
          Отмена
        </Button>
        <Button
          className="flex-1"
          disabled={!title.trim() || members.size < 2}
          loading={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              const memberIds = [...members];
              const r = group
                ? await updateTeamGroupAction({ chatId: group.id, title: title.trim(), memberIds })
                : await createTeamGroupAction({ title: title.trim(), memberIds });
              if (!r.ok) return setError(r.fieldErrors?.title?.[0] ?? r.fieldErrors?.memberIds?.[0] ?? r.message);
              toast.show(group ? "Группа сохранена" : "Группа создана", "success");
              onSaved("chatId" in r.data ? r.data.chatId : null);
              onClose();
            })
          }
        >
          {group ? "Сохранить" : "Создать"}
        </Button>
      </div>
      {group ? (
        <button
          type="button"
          disabled={pending}
          className="mt-4 w-full text-center text-sm font-medium text-danger hover:underline disabled:opacity-60"
          onClick={() => {
            if (!window.confirm(`Закрыть группу «${group.title}»? Она пропадёт из списка, писать в неё будет нельзя. Переписка сохранится.`)) return;
            start(async () => {
              const r = await archiveTeamGroupAction({ chatId: group.id });
              if (!r.ok) return setError(r.message);
              toast.show("Группа закрыта", "success");
              onSaved(null);
              onClose();
            });
          }}
        >
          Закрыть группу
        </button>
      ) : null}
    </Dialog>
  );
}

/** Срок по умолчанию: сегодня 18:00, вечером — завтра 10:00. */
function defaultDue(): { date: string; time: string } {
  const { time } = toBizParts(new Date());
  return time < "17:00" ? { date: bizToday(), time: "18:00" } : { date: addDays(bizToday(), 1), time: "10:00" };
}

/** Задача из чата: одному, общая на нескольких или каждому своя. Исполнители — руководитель и менеджеры чата. */
export function TaskDialog({
  open,
  onClose,
  chatId,
  candidates,
  defaultAssigneeIds,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  chatId: string;
  /** кому можно поставить: активные руководитель и менеджеры этого чата */
  candidates: TeamPerson[];
  defaultAssigneeIds: string[];
  onCreated: () => void;
}) {
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [assignees, setAssignees] = useState<Set<string>>(() => new Set(defaultAssigneeIds));
  const [mode, setMode] = useState<"each" | "shared">("each");
  const [due, setDue] = useState(defaultDue);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [clientMsgId, setClientMsgId] = useState(() => crypto.randomUUID());
  const many = assignees.size > 1;

  return (
    <Dialog open={open} onClose={onClose} title="Поставить задачу">
      <Field label="Что сделать" htmlFor="team-task-title">
        <Input id="team-task-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="Например: обзвонить клиентов без ответа" required autoFocus />
      </Field>
      <Field label="Подробнее (необязательно)" htmlFor="team-task-desc">
        <Textarea id="team-task-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} rows={2} />
      </Field>
      {candidates.length > 1 ? (
        <Field label="Кому" htmlFor="team-task-assignees">
          <PeopleChecklist people={candidates} selected={assignees} onChange={setAssignees} idPrefix="team-task-assignee" />
        </Field>
      ) : candidates.length === 1 ? (
        <p className="mb-4 text-sm text-muted">
          Кому: <span className="font-semibold text-ink">{candidates[0]!.name}</span>
        </p>
      ) : (
        <p className="mb-4 text-sm text-danger">В этом чате некому поставить задачу: исполнитель — руководитель или менеджер.</p>
      )}
      {many ? (
        <div className="mb-4">
          <Segmented
            label="Как выполнять"
            variant="chips"
            value={mode}
            onChange={setMode}
            options={[
              { value: "each", label: "Каждому своя" },
              { value: "shared", label: "Общая — выполнит любой" },
            ]}
          />
          <p className="mt-1.5 text-sm text-subtle">
            {mode === "each" ? "У каждого своя задача, в чате видно, кто уже выполнил." : "Одна задача на всех: выполнил один — закрыта у всех."}
          </p>
        </div>
      ) : null}
      <div className="grid grid-cols-[1fr_110px] gap-2">
        <Field label="Срок" htmlFor="team-task-date">
          <Input id="team-task-date" type="date" value={due.date} min={bizToday()} onChange={(e) => setDue((d) => ({ ...d, date: e.target.value }))} required />
        </Field>
        <Field label="Время" htmlFor="team-task-time">
          <Input id="team-task-time" type="time" value={due.time} onChange={(e) => setDue((d) => ({ ...d, time: e.target.value }))} required />
        </Field>
      </div>
      <ErrorLine error={error} />
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={onClose}>
          Отмена
        </Button>
        <Button
          className="flex-1"
          disabled={!title.trim() || assignees.size === 0 || !due.date || !due.time}
          loading={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await createTeamTaskAction({
                chatId,
                clientMsgId,
                mode: many ? mode : "single",
                assigneeIds: [...assignees],
                title: title.trim(),
                description: description.trim() || null,
                dueDate: due.date,
                dueTime: due.time,
              });
              if (!r.ok) return setError(r.fieldErrors?.title?.[0] ?? r.fieldErrors?.dueDate?.[0] ?? r.message);
              toast.show(many ? `Задача поставлена: ${assignees.size}` : "Задача поставлена", "success");
              setTitle("");
              setDescription("");
              setClientMsgId(crypto.randomUUID());
              onCreated();
              onClose();
            })
          }
        >
          Поставить
        </Button>
      </div>
    </Dialog>
  );
}
