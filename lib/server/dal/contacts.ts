import "server-only";
import { z } from "zod";
import { parseDealNumber } from "@/lib/domain/deal-number";
import { phoneDigits } from "@/lib/domain/phone";
import type { SessionUser } from "../auth";
import { assertStaff } from "../authz";
import { mapDbError, notFound } from "../errors";
import { createUserClient } from "../supabase/user";
import { sanitizeQuery } from "./deals";

export type ContactRowDTO = { id: string; fullName: string; phone: string | null; city: string | null; companyName: string | null; createdAt: string };

const contactRow = z.object({
  id: z.uuid(),
  full_name: z.string(),
  phone_e164: z.string().nullable(),
  city: z.string().nullable(),
  company_name: z.string().nullable(),
  created_at: z.string(),
});

const toRow = (r: z.infer<typeof contactRow>): ContactRowDTO => ({
  id: r.id,
  fullName: r.full_name,
  phone: r.phone_e164,
  city: r.city,
  companyName: r.company_name,
  createdAt: r.created_at,
});

export async function listContacts(user: SessionUser, page = 0): Promise<{ items: ContactRowDTO[]; hasMore: boolean }> {
  assertStaff(user);
  const db = await createUserClient();
  const size = 50;
  const { data, error } = await db
    .from("contacts")
    .select("id, full_name, phone_e164, city, company_name, created_at")
    .is("archived_at", null)
    .is("merged_into_id", null)
    .eq("is_internal", false)
    .order("created_at", { ascending: false })
    .range(page * size, page * size + size);
  if (error) throw mapDbError(error);
  const rows = z.array(contactRow).parse(data ?? []).map(toRow);
  return { items: rows.slice(0, size), hasMore: rows.length > size };
}

export type ContactDTO = ContactRowDTO & {
  phonesExtra: string[];
  address: string | null;
  note: string | null;
  email: string | null;
  messengerName: string | null;
  source: string;
  version: number;
  archived: boolean;
  deals: { number: number; title: string; status: "open" | "won" | "lost"; stageName: string; createdAt: string }[];
};

export async function getContact(user: SessionUser, id: string): Promise<ContactDTO> {
  assertStaff(user);
  const db = await createUserClient();
  const { data, error } = await db
    .from("contacts")
    .select(
      "id, full_name, phone_e164, phones_extra, city, address, company_name, note, email, messenger_name, source_channel, version, archived_at, created_at, " +
        "deals(number, title, status, created_at, stage:pipeline_stages(name))",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw mapDbError(error);
  const r = z
    .object({
      id: z.uuid(),
      full_name: z.string(),
      phone_e164: z.string().nullable(),
      phones_extra: z.array(z.string()),
      city: z.string().nullable(),
      address: z.string().nullable(),
      company_name: z.string().nullable(),
      note: z.string().nullable(),
      email: z.string().nullable(),
      messenger_name: z.string().nullable(),
      source_channel: z.string(),
      version: z.number().int(),
      archived_at: z.string().nullable(),
      created_at: z.string(),
      deals: z.array(
        z.object({ number: z.number(), title: z.string(), status: z.enum(["open", "won", "lost"]), created_at: z.string(), stage: z.object({ name: z.string() }).nullable() }),
      ),
    })
    .safeParse(data);
  if (!r.success) throw notFound();
  const c = r.data;
  return {
    id: c.id,
    fullName: c.full_name,
    phone: c.phone_e164,
    phonesExtra: c.phones_extra,
    city: c.city,
    address: c.address,
    companyName: c.company_name,
    note: c.note,
    email: c.email,
    messengerName: c.messenger_name,
    source: c.source_channel,
    version: c.version,
    archived: c.archived_at !== null,
    createdAt: c.created_at,
    deals: c.deals
      .map((d) => ({ number: d.number, title: d.title, status: d.status, stageName: d.stage?.name ?? "", createdAt: d.created_at }))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
  };
}

export type SearchResultDTO = {
  deals: { number: number; contactName: string; title: string; status: "open" | "won" | "lost" }[];
  contacts: ContactRowDTO[];
};

/** Глобальный поиск: номер сделки (в т.ч. номер amoCRM), имя, телефон. Ввод очищается от служебных символов. */
export async function search(user: SessionUser, rawQuery: string): Promise<SearchResultDTO> {
  assertStaff(user);
  const q = sanitizeQuery(rawQuery);
  if (q.length < 2) return { deals: [], contacts: [] };
  const db = await createUserClient();
  const num = parseDealNumber(q);
  const digits = phoneDigits(q);
  const like = `*${q.replace(/\s+/g, "*")}*`;

  const dealParts = [`contact_name.ilike.${like}`, `title.ilike.${like}`, `contract_number.ilike.${like}`];
  if (num !== null) dealParts.push(`number.eq.${num}`);
  if (digits.length >= 4) dealParts.push(`contact_phone.ilike.*${digits}*`);
  const contactParts = [`full_name.ilike.${like}`, `company_name.ilike.${like}`];
  if (digits.length >= 4) contactParts.push(`phone_e164.ilike.*${digits}*`);

  const [deals, contacts] = await Promise.all([
    db.from("deal_board_items").select("number, contact_name, title, status").is("archived_at", null).or(dealParts.join(",")).order("created_at", { ascending: false }).limit(20),
    db
      .from("contacts")
      .select("id, full_name, phone_e164, city, company_name, created_at")
      .is("archived_at", null)
      .is("merged_into_id", null)
      .or(contactParts.join(","))
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  if (deals.error) throw mapDbError(deals.error);
  if (contacts.error) throw mapDbError(contacts.error);
  return {
    deals: z
      .array(z.object({ number: z.number(), contact_name: z.string(), title: z.string(), status: z.enum(["open", "won", "lost"]) }))
      .parse(deals.data ?? [])
      .map((d) => ({ number: d.number, contactName: d.contact_name, title: d.title, status: d.status })),
    contacts: z.array(contactRow).parse(contacts.data ?? []).map(toRow),
  };
}
