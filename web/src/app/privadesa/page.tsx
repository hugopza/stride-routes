import { t } from "@/i18n";

export const metadata = { title: t.privacy.title };

/** What is stored and who receives it. Keep it in step with the migrations and with every outside service. */
export default function PrivacyPage() {
  return (
    <article className="space-y-6 pb-4">
      <h1 className="text-[1.6rem] leading-tight font-extrabold tracking-tight">{t.privacy.title}</h1>
      {t.privacy.sections.map((s) => (
        <section key={s.title}>
          <h2 className="text-base font-bold">{s.title}</h2>
          {s.lead && <p className="mt-1 text-sm">{s.lead}</p>}
          {s.items && (
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm">
              {s.items.map((i) => <li key={i}>{i}</li>)}
            </ul>
          )}
        </section>
      ))}
    </article>
  );
}
