"use client";

import { useState, type ClipboardEvent } from "react";
import { cn } from "@/lib/cn";
import { cleanNational, composePhone, groupNational, splitPhone } from "@/lib/domain/phone";

/**
 * Телефон: «+» стоит всегда, рядом — код страны (по умолчанию 7, Казахстан), дальше сам номер группами «701 123 45 67».
 * «8 701…», «+7 701…» и «7701…», набранные или вставленные целиком, поле приводит к одному виду само.
 * На сервер уходит «+77011234567»: через скрытое поле name (обычные формы) или через onChange (управляемые формы).
 */
export function PhoneInput({
  id,
  name,
  defaultValue,
  value,
  onChange,
  invalid,
  disabled,
  autoFocus,
  className,
  describedBy,
}: {
  id: string;
  name?: string;
  defaultValue?: string | null;
  /** управляемое поле: значение в любом виде (из базы — E.164) */
  value?: string;
  onChange?: (phone: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  className?: string;
  describedBy?: string;
}) {
  const [own, setOwn] = useState(() => splitPhone(value ?? defaultValue));
  // управляемое поле пересчитывается из value, только если оно поменялось снаружи
  const [prevValue, setPrevValue] = useState(value);
  if (value !== undefined && value !== prevValue) {
    setPrevValue(value);
    if (composePhone(own.cc, own.national) !== value) setOwn(splitPhone(value));
  }
  const { cc, national } = own;

  const update = (nextCc: string, nextNational: string) => {
    const c = nextCc.replace(/\D/g, "").slice(0, 3);
    const n = cleanNational(c || "7", nextNational);
    setOwn({ cc: c, national: n });
    onChange?.(composePhone(c || "7", n));
  };

  // вставка целого номера в любом виде — с кодом страны, если он есть
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!/\d{6,}/.test(text.replace(/\D/g, ""))) return;
    e.preventDefault();
    const split = text.trim().startsWith("+") ? splitPhone(text) : { cc: cc || "7", national: text };
    update(split.cc, split.national);
  };

  const box = "rounded-sm border border-rule bg-raised text-ink transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25";
  return (
    <div className={cn("flex w-full items-stretch", box, invalid && "border-danger", disabled && "opacity-60", className)}>
      <span className="flex items-center gap-0.5 border-r border-rule py-2.5 pl-3.5 pr-1.5 tabular-nums">
        <span aria-hidden="true" className="font-semibold text-muted">
          +
        </span>
        <input
          aria-label="Код страны"
          inputMode="numeric"
          autoComplete="off"
          value={cc}
          disabled={disabled}
          onChange={(e) => update(e.target.value, national)}
          onBlur={() => !cc && update("7", national)}
          className="w-[2.6ch] bg-transparent font-semibold focus:outline-none"
          style={{ width: `${Math.max(1, cc.length) + 0.6}ch` }}
        />
      </span>
      <input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="off"
        autoFocus={autoFocus}
        disabled={disabled}
        value={groupNational(cc || "7", national)}
        onChange={(e) => update(cc, e.target.value)}
        onPaste={onPaste}
        placeholder={cc === "7" ? "701 123 45 67" : "номер"}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        className="min-w-0 flex-1 bg-transparent px-3 py-2.5 tabular-nums placeholder:text-subtle focus:outline-none"
      />
      {name ? <input type="hidden" name={name} value={composePhone(cc || "7", national)} /> : null}
    </div>
  );
}
