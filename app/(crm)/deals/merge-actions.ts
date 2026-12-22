"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { normalizePhone } from "@/lib/domain/phone";
import { defineAction } from "@/lib/server/action";
import { assertDealAccess } from "@/lib/server/authz";
import { mapDbError } from "@/lib/server/errors";
import { createAdminClient } from "@/lib/server/supabase/admin";
import { uuid } from "@/lib/validation/common";

// Второй номер в сделке и объединение сделок (13.11). Вписать номер может тот, кто ведёт сделку (свою — менеджер,
// любую — руководитель и цех). Номер другого клиента: его открытые сделки (в том числе чужие — их менеджер не видит)
// показываются в окне подтверждения коротко: номер, название, этап, ответственный. Проверка частая — с лимитом,
// чтобы номерами нельзя было перебирать чужих клиентов.

const phone = z
  .string()
  .trim()
  .max(40)
  .transform((v, ctx) => {
    const e164 = normalizePhone(v);
    if (!e164) {
      ctx.addIssue({ code: "custom", message: "Проверьте номер телефона" });
      return z.NEVER;
    }
    return e164;
  });

const mergeDeal = z.object({
  id: z.uuid(),
  number: z.number().int(),
  title: z.string(),
  stage: z.string(),
  owner_id: z.uuid().nullable(),
  owner_name: z.string().nullable(),
  blocked: z.enum(["payments", "measurement", "extra_orders"]).nullable(),
});
const preview = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new") }),
  z.object({ kind: z.literal("same") }),
  z.object({ kind: z.literal("internal") }),
  z.object({
    kind: z.literal("merge"),
    contact: z.object({ id: z.uuid(), name: z.string(), phone: z.string().nullable() }),
    deals: z.array(mergeDeal),
    closed_count: z.number().int(),
  }),
]);

export type MergeDealDTO = {
  id: string;
  number: number;
  title: string;
  stage: string;
  ownerId: string | null;
  ownerName: string | null;
  blocked: "payments" | "measurement" | "extra_orders" | null;
};
export type MergePreviewDTO =
  | { kind: "new"; phone: string }
  | { kind: "same"; phone: string }
  | { kind: "internal"; phone: string }
  | { kind: "merge"; phone: string; contactName: string; deals: MergeDealDTO[]; closedCount: number };

export const previewDealMergeAction = defineAction({
  name: "deals.mergePreview",
  schema: z.strictObject({ dealId: uuid, phone }),
  roles: ["admin", "manager"],
  rateLimit: { scope: "deal_merge_preview", max: 30, windowSec: 600 },
  handler: async (input, { user, requestId }): Promise<MergePreviewDTO> => {
    await assertDealAccess(user, input.dealId, "edit");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_merge_preview", { p_deal_id: input.dealId, p_phone: input.phone });
    if (error) throw mapDbError(error);
    const r = preview.parse(data);
    if (r.kind === "new" || r.kind === "same" || r.kind === "internal") return { kind: r.kind, phone: input.phone } as MergePreviewDTO;
    return {
      kind: "merge",
      phone: input.phone,
      contactName: r.contact.name,
      closedCount: r.closed_count,
      deals: r.deals.map((d) => ({
        id: d.id,
        number: d.number,
        title: d.title,
        stage: d.stage,
        ownerId: d.owner_id,
        ownerName: d.owner_name,
        blocked: d.blocked,
      })),
    };
  },
});

export const mergeDealPhoneAction = defineAction({
  name: "deals.mergePhone",
  schema: z.strictObject({
    dealId: uuid,
    phone,
    // что менеджер видел в окне подтверждения: изменилось — база откажет, окно покажется заново
    expected: z.array(z.strictObject({ id: uuid, ownerId: uuid.nullable() })).max(50),
  }),
  roles: ["admin", "manager"],
  rateLimit: { scope: "deal_merge", max: 20, windowSec: 600 },
  handler: async (input, { user, requestId }) => {
    const deal = await assertDealAccess(user, input.dealId, "edit");
    const admin = createAdminClient({ actorId: user.id, actorKind: "user", requestId });
    const { data, error } = await admin.rpc("svc_merge_deal_phone", {
      p_actor: user.id,
      p_deal_id: input.dealId,
      p_phone: input.phone,
      p_expected: input.expected.map((e) => ({ id: e.id, owner_id: e.ownerId })),
    });
    if (error) throw mapDbError(error);
    const r = z.object({ kind: z.enum(["added", "merged"]), merged: z.array(z.number().int()) }).parse(data);
    revalidatePath("/deals");
    revalidatePath(`/deals/${deal.number}`);
    revalidatePath("/inbox");
    return { kind: r.kind, merged: r.merged };
  },
});
