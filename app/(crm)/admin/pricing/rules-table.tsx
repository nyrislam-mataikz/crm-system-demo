"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatMoney, groupThousands, parseMoneyInput } from "@/lib/domain/money";
import { PRICE_GROUP_LABEL, QUOTE_UNIT_LABEL, type PriceRule, type PriceRuleGroup } from "@/lib/domain/quotes";
import { updatePriceRuleAction } from "./actions";

const GROUPS: PriceRuleGroup[] = ["door", "option", "hardware", "install", "other"];

/** Прайс по группам: цена и подпись правятся в строке, «Убрать из прайса» прячет строку из новых КП. */
export function PriceRulesTable({ rules }: { rules: PriceRule[] }) {
  return (
    <div className="space-y-4">
      {GROUPS.map((g) => {
        const list = rules.filter((r) => r.grp === g);
        if (!list.length) return null;
        return (
          <Card key={g}>
            <CardHeader title={PRICE_GROUP_LABEL[g]} eyebrow={`${list.length} ${list.length === 1 ? "строка" : list.length < 5 ? "строки" : "строк"}`} />
            <ul className="divide-y divide-rule">
              {list.map((r) => (
                <Row key={r.id} rule={r} />
              ))}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}

function Row({ rule }: { rule: PriceRule }) {
  const router = useRouter();
  const toast = useToast();
  const [price, setPrice] = useState(rule.price.replace(/\.00$/, ""));
  const [label, setLabel] = useState(rule.label);
  const [busy, setBusy] = useState(false);
  const dirty = price !== rule.price.replace(/\.00$/, "") || label !== rule.label;

  async function save(active: boolean) {
    setBusy(true);
    const r = await updatePriceRuleAction({ ruleId: rule.id, version: rule.version, price, label, active });
    setBusy(false);
    if (!r.ok) {
      toast.show(r.fieldErrors ? Object.values(r.fieldErrors).flat()[0] ?? r.message : r.message, "error");
      return;
    }
    toast.show(active === rule.active ? "Сохранено" : active ? "Строка снова в прайсе" : "Строка убрана из прайса", "success");
    router.refresh();
  }

  return (
    <li className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3", !rule.active && "opacity-60")}>
      <div className="min-w-0 flex-1 basis-64">
        <Input value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Название" maxLength={120} className="text-sm" />
        <div className="mt-1 text-xs text-subtle">
          {QUOTE_UNIT_LABEL[rule.unit]} · {rule.code}
          {!rule.active ? " · убрано из прайса" : null}
        </div>
      </div>
      <div className="w-40">
        <Input
          value={(price.startsWith("-") ? "−" : "") + groupThousands(price.replace("-", ""))}
          // минус — только у опций (скидка за упрощённую комплектацию); у дверей, фурнитуры и установки цена не бывает отрицательной
          onChange={(e) => {
            const raw = e.target.value;
            const neg = rule.grp === "option" && /^\s*[-−]/.test(raw);
            setPrice((neg ? "-" : "") + parseMoneyInput(raw.replace(/[-−]/g, "")));
          }}
          inputMode="decimal"
          aria-label="Цена"
          className="text-right font-semibold tabular-nums"
        />
        <div className="mt-1 text-right text-xs text-subtle">{formatMoney(rule.price)}</div>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" disabled={!dirty || busy} loading={busy && dirty} onClick={() => save(rule.active)}>
          Сохранить
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(!rule.active)}>
          {rule.active ? "Убрать" : "Вернуть"}
        </Button>
      </div>
    </li>
  );
}
