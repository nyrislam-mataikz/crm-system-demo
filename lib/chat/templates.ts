// Скрипты в переписке: подстановка имени клиента. В тексте скрипта можно написать {имя} — при вставке оно заменится
// на имя клиента («Здравствуйте, {имя}!» → «Здравствуйте, Айгерим!»). Имени нет (или вместо имени номер телефона) —
// {имя} убирается вместе с запятой перед ним: «Здравствуйте!».

const PLACEHOLDER = /\{\s*имя\s*\}/giu;

/** Имя для обращения: первое слово, только буквы (и дефис/апостроф). Номер, эмодзи, «[метка]» — не имя. */
export function addressName(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0]?.replace(/[.,!]+$/, "") ?? "";
  if (!first || first.length > 40 || !/^\p{L}[\p{L}'’-]*$/u.test(first)) return null;
  return first;
}

export function fillTemplate(body: string, clientName: string | null | undefined): string {
  const name = addressName(clientName);
  if (name) return body.replace(PLACEHOLDER, name);
  return body
    .replace(/[ \t]*,[ \t]*\{\s*имя\s*\}/giu, "")
    .replace(/[ \t]*\{\s*имя\s*\}[ \t]*,?/giu, " ")
    .replace(/ {2,}/g, " ")
    .replace(/ +([!?.,])/g, "$1")
    .replace(/^ +| +$/gm, "");
}
