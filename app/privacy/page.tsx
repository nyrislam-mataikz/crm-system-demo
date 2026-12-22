import type { Metadata } from "next";
import { Logo } from "@/components/ui/logo";

export const metadata: Metadata = { title: "Политика конфиденциальности", robots: { index: true, follow: false } };

// Публичная страница: нужна Meta для перевода приложения WhatsApp в режим Live.
// ⚠ Текст-заготовка. Окончательный текст согласует руководство компании (юрист) — передаётся через менеджера.
export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <Logo />
      <h1 className="mt-6 font-display text-3xl font-semibold tracking-display">Политика конфиденциальности</h1>
      <div className="mt-6 space-y-4 text-[15px] leading-relaxed text-muted">
        <p>
          DEMO CRM обрабатывает данные клиентов (имя, номер телефона, адрес объекта, переписку в WhatsApp) только для
          консультации, расчёта стоимости, замера, изготовления и установки дверей.
        </p>
        <p>
          Данные хранятся в защищённой системе учёта заявок, доступ к ним есть только у сотрудников, которым он нужен для работы.
          Данные не продаются и не передаются третьим лицам, кроме случаев, предусмотренных законодательством Республики Казахстан.
        </p>
        <p>
          Чтобы уточнить, изменить или удалить свои данные, напишите нам в WhatsApp или на info@demo-crm.example.
        </p>
      </div>
    </main>
  );
}
