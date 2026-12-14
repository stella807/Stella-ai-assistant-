import { useEffect, useState } from "react";
import {
  CLUB_MONTHLY_DUES_CENTS, CONCIERGE_CATEGORIES, DRIVER_RATE_CARD, ELITE_ONLY, ERRAND_TIERS, PA_HOURLY_RATE_CENTS, errandPayoutCents,
  QUICK_TASK_CATEGORIES, defaultHoursFor, featureLabel,
  includedConciergeHours, isElitePlan, isHourlyCategory, minutesFor, serviceFeeFor,
  type LaunchOffer, type Plan, type PlanId,
} from "@safehubby/core";
import { api } from "../api.ts";
import { useLanguage } from "../i18n.tsx";
import { PlanComparison } from "./PlanComparison.tsx";

import { money } from "../money.ts";
import { choiceLabel } from "../app/ask-copy.ts";
import { localized } from "../app/server-es.ts";
import { PlanName } from "../app/plan-name.tsx";

/**
 * What everything costs, before anybody signs up.
 *
 * The gap this closes: a visitor could not find out what a plan cost, or what
 * sending somebody actually costs, without first creating an account and
 * navigating to the billing screen. That is a lot to ask of a stranger, and
 * it is the opposite of how the rest of this app treats prices — the plan
 * cards show the discount before you agree to it, the concierge form shows
 * the fee before you book. The landing page was the one place still asking
 * for a commitment before showing a number.
 *
 * It also draws the line the copy used to blur. "Grab something, check on a
 * friend, or just be there" described two different services as one: a short
 * errand, and somebody staying with a person who should not be alone. They
 * have different prices, different lengths, and — the part that matters —
 * different people, because only a personal assistant is dispatched to the
 * second (see roster.ts).
 */
export function PublicPricing({ onGetStarted }: { onGetStarted: () => void }) {
  const { t, language } = useLanguage();
  const [plans, setPlans] = useState<any[]>([]);
  const [eliteUnlock, setEliteUnlock] = useState<Awaited<ReturnType<typeof api.catalog>>["eliteUnlock"] | null>(null);

  useEffect(() => {
    api.catalog().then((c) => { setPlans(c.plans); setEliteUnlock(c.eliteUnlock); }).catch(() => {});
  }, []);

  // The hours each paid plan includes, read from the same numbers the app bills against.
  const hoursList = plans
    .filter((p) => p.monthlyCents > 0 && !isElitePlan(p.id as PlanId) && (p.includedConciergeHours ?? includedConciergeHours(p.id as PlanId)) > 0)
    .map((p) => `${p.name}: ${p.includedConciergeHours ?? includedConciergeHours(p.id as PlanId)} ${language === "es" ? "h" : "hrs"}`)
    .join(" · ");

  const errands = CONCIERGE_CATEGORIES.filter((c) => QUICK_TASK_CATEGORIES.includes(c.id));
  const concierge = CONCIERGE_CATEGORIES.filter((c) => !QUICK_TASK_CATEGORIES.includes(c.id));

  return (
    <>
      <section className="card card-lead stack glow-border">
        <h2>{t("pricing.heading")}</h2>
        <p className="small muted" style={{ margin: 0 }}>{t("pricing.subtitle")}</p>

        <table className="pay-table">
          <thead>
            <tr><th>{t("pricing.plan")}</th><th>{t("pricing.perMonth")}</th><th>{t("pricing.people")}</th></tr>
          </thead>
          <tbody>
            {plans.filter((p) => !isElitePlan(p.id as PlanId)).map((p) => {
              const offer = p.monthlyOffer;
              const discounted = Boolean(offer?.discounted) && p.monthlyCents > 0;
              return (
                <tr key={p.id}>
                  <td>
                    <PlanName id={p.id} name={p.name} />
                    {p.id === "premium-plus" && (
                      <div className="plan-tag" style={{ marginTop: 2 }}>{t("plans.mostPicked")}</div>
                    )}
                  </td>
                  <td>
                    {p.monthlyCents === 0 ? t("pricing.free") : (
                      <>
                        {discounted && <s className="plan-was">{money(p.monthlyCents)}</s>}
                        {money(discounted ? offer.payCents : p.monthlyCents)}
                      </>
                    )}
                  </td>
                  <td>{p.seats}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="tiny muted" style={{ margin: 0 }}>{t("pricing.freeNote")}</p>
      </section>

      <PlanComparison plans={plans.filter((p) => !isElitePlan(p.id as PlanId))} />

      {/* Elite is shown only once it opens. A "coming soon" tier priced in the
          thousands next to the everyday plans made those look odd, and nobody
          can join it yet. Members who ask are told about it directly. */}
      {eliteUnlock?.unlocked && <EliteShowcase plans={plans.filter((p) => isElitePlan(p.id as PlanId))} eliteUnlock={eliteUnlock} />}

      {/* The club is its own membership, so a visitor sees it and its price
          here and can join on a free account, without buying a PA plan. */}
      <section className="card stack" aria-label={t("wingman.title")}>
        <h2>{t("wingman.title")}</h2>
        <p className="small muted" style={{ margin: 0 }}>{t("wingman.publicBlurb").replace("{amount}", money(CLUB_MONTHLY_DUES_CENTS))}</p>
        <img src="/img/wingman-gift-box.jpg" alt={t("wingman.giftBoxAlt")} loading="lazy"
          style={{ width: "100%", height: "auto", borderRadius: 12, display: "block" }} />
        <p className="small" style={{ margin: 0 }}>{t("wingman.giftBox")}</p>
        <p className="tiny muted" style={{ margin: 0 }}>{t("wingman.publicHow")}</p>
        <button className="btn btn-ghost btn-block" onClick={onGetStarted}>{t("wingman.publicCta")}</button>
      </section>

      {/* The two services, priced and kept apart. */}
      <section className="card stack">
        <h2>{t("pricing.sendSomeone")}</h2>

        <div className="stack" style={{ gap: 4 }}>
          <strong className="small">{t("pricing.errandsTitle")}</strong>
          <p className="tiny muted" style={{ margin: 0 }}>{t("pricing.errandsBlurb")}</p>
        </div>
        <TaskPrices categories={errands} />

        <div className="stack" style={{ gap: 4, marginTop: 4 }}>
          <strong className="small">{t("pricing.conciergeTitle")}</strong>
          <p className="tiny muted" style={{ margin: 0 }}>{t("pricing.conciergeBlurb")}</p>
        </div>
        <TaskPrices categories={concierge} />

        <p className="tiny muted" style={{ margin: 0 }}>{t("pricing.includedNote").replace("{hours}", hoursList)}</p>
        <p className="tiny muted" style={{ margin: 0 }}>{t("pricing.capNote")}</p>
      </section>

      <button className="btn btn-primary btn-block" onClick={onGetStarted}>
        {t("landing.getStarted")}
      </button>
    </>
  );
}

/**
 * Elite's own "what's included" — kept out of `PlanComparison` on purpose.
 * That table compares the four everyday tiers on the handful of features
 * that actually *differ* between them; Elite already has every one of
 * those (`features: [...PLUS_FEATURES, ...ELITE_ONLY]`), so dropping it in
 * there would just paint a row of checkmarks that says nothing about what
 * Elite is actually for. What's worth showing instead is `ELITE_ONLY` —
 * the catalogue no everyday tier reaches at any price — and the ladder's
 * own shape: price and included hours scale with how many people the
 * membership covers, 1 → 2 → 6, not the everyday ladder's household size.
 */
function EliteShowcase({ plans, eliteUnlock }: {
  plans: (Plan & { monthlyOffer?: LaunchOffer })[];
  eliteUnlock: {
    thresholdCents: number; trailingRevenueCents: number; unlocked: boolean; percent: number;
    targetClientsLow: number; targetClientsHigh: number; safetyMultiple: number;
  } | null;
}) {
  const { t, language } = useLanguage();
  const e = ELITE_COPY[language === "es" ? "es" : "en"];
  const [open, setOpen] = useState(true);
  if (plans.length === 0) return null;
  const rungs = [...plans].sort((a, b) => a.seats - b.seats);
  const locked = rungs.some((p) => (p as unknown as { locked?: boolean }).locked);

  return (
    <section className="card stack glow-border" aria-label="Elite">
      <button className="row-between" style={{ width: "100%", background: "none", border: "none", padding: 0, cursor: "pointer" }}
        aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <h3 style={{ margin: 0 }}>
          {e.title}
          {locked && <span className="plan-tag" style={{ marginLeft: 8 }}>{e.soon}</span>}
        </h3>
        <span className="chev">{open ? "︿" : "﹀"}</span>
      </button>
      <p className="tiny muted" style={{ margin: 0 }}>{e.lead}</p>

      {open && (
        <>
          {locked && eliteUnlock && (
            <div className="card card-quiet stack" style={{ gap: 6 }}>
              <strong className="small">{e.whyTitle}</strong>
              <p className="tiny muted" style={{ margin: 0 }}>
                {e.why(eliteUnlock.safetyMultiple, eliteUnlock.targetClientsLow, eliteUnlock.targetClientsHigh)}
              </p>
              <div className="progress-track" role="progressbar" aria-valuenow={eliteUnlock.percent} aria-valuemin={0} aria-valuemax={100}>
                <div className="progress-fill" style={{ width: `${eliteUnlock.percent}%` }} />
              </div>
              <p className="tiny muted" style={{ margin: 0 }}>
                {e.progress(money(eliteUnlock.trailingRevenueCents), money(eliteUnlock.thresholdCents), eliteUnlock.percent)}
              </p>
            </div>
          )}

          <table className="pay-table">
            <thead>
              {/* Two different things, in two columns on purpose: the desk
                  answers around the clock, and an assistant's time on the
                  ground is an allowance. See DESK_COVERAGE in elite.ts. */}
              <tr><th>{t("pricing.plan")}</th><th>{t("pricing.perMonth")}</th><th>{t("pricing.people")}</th><th>{e.hours}</th></tr>
            </thead>
            <tbody>
              {rungs.map((p) => (
                <tr key={p.id}>
                  <td><PlanName id={p.id} name={p.name} /></td>
                  <td>
                    {p.monthlyOffer?.discounted && <s className="plan-was">{money(p.monthlyCents)}</s>}{" "}
                    {money(p.monthlyOffer?.discounted ? p.monthlyOffer.payCents : p.monthlyCents)}
                  </td>
                  <td>{p.seats}</td>
                  {/* On call at any hour; the number is the hours already
                      paid for, with more billed at the hourly rate. */}
                  <td>{e.unlimited}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <ul className="tiny" style={{ margin: 0, paddingLeft: 18 }}>
            {ELITE_ONLY.map((f) => <li key={f}>{e.features[f] ?? featureLabel(f)}</li>)}
          </ul>
        </>
      )}
    </section>
  );
}

/** The Elite section's words. Feature names are kept here by id because
 *  core's `featureLabel` is English only. */
const ELITE_COPY = {
  en: {
    title: "Elite: what's included",
    soon: "Coming soon",
    lead: "Every Elite plan gets the same 24/7 desk, including a concierge doctor on retainer, paid for by Safehubby rather than billed to you. A personal assistant is on call 24/7 on every Elite plan. Assistant hours are unlimited on every Elite plan: your dues cover them all. The plans differ in how many people they cover.",
    whyTitle: "Not open yet: why, and what opens it",
    why: (multiple: number, low: number, high: number) =>
      `Elite includes a monthly spending allowance that Safehubby pays for. We're holding the plan until the business earns ${multiple}× what that allowance would cost if our first ${low}–${high} members on each plan all used it in full in the same month. We cover the commitment first, then sell the plan.`,
    progress: (have: string, need: string, pct: number) => `${have} of ${need} needed (${pct}%).`,
    hours: "Assistant",
    hrs: "hrs/mo included",
    unlimited: "Unlimited",
    features: {
      "private-aviation": "Private jet travel",
      "yacht-charter": "Yacht charter",
      "luxury-property": "Villas and property",
      "event-production": "Event production",
      "premium-hospitality": "Hotels and hospitality",
      "lifestyle-manager": "Lifestyle manager",
      "concierge-doctor": "Concierge doctor",
    } as Record<string, string>,
  },
  es: {
    title: "Elite: lo que incluye",
    soon: "Próximamente",
    lead: "Todos los planes Elite tienen el mismo servicio 24/7, incluido un médico concierge, que paga Safehubby y no se te cobra aparte. En todos los planes Elite tienes un asistente personal disponible 24/7. Las horas de asistente son ilimitadas en todos los planes Elite: tu cuota las cubre todas. Los planes cambian en cuántas personas cubren.",
    whyTitle: "Todavía no está abierto: por qué y qué lo abre",
    why: (multiple: number, low: number, high: number) =>
      `Elite incluye un fondo mensual para gastos que paga Safehubby. No abriremos el plan hasta que el negocio genere ${multiple} veces lo que costaría ese fondo si nuestros primeros ${low} a ${high} miembros de cada plan lo usaran completo en el mismo mes. Primero cubrimos el compromiso, después vendemos el plan.`,
    progress: (have: string, need: string, pct: number) => `${have} de ${need} necesarios (${pct}%).`,
    hours: "Asistente",
    hrs: "h/mes incluidas",
    unlimited: "Ilimitadas",
    features: {
      "private-aviation": "Viajes en jet privado",
      "yacht-charter": "Alquiler de yates",
      "luxury-property": "Villas y propiedades",
      "event-production": "Producción de eventos",
      "premium-hospitality": "Hoteles y hospitalidad",
      "lifestyle-manager": "Gerente de estilo de vida",
      "concierge-doctor": "Médico concierge",
    } as Record<string, string>,
  },
} as const;

/** Units and the one phrase the price tables add, in the reader's language. */
const UNITS = {
  en: { hours: "hr", perHour: "/hr", forBooking: " for that booking", miles: "mi" },
  es: { hours: "h", perHour: "/hora", forBooking: " por esa reserva", miles: "millas" },
} as const;

function TaskPrices({ categories }: { categories: typeof CONCIERGE_CATEGORIES }) {
  const { t, language } = useLanguage();
  const lang = language === "es" ? "es" : "en";
  const u = UNITS[lang];
  return (
    <table className="pay-table">
      <thead>
        <tr><th>{t("pricing.task")}</th><th>{t("pricing.typical")}</th><th>{t("pricing.youPay")}</th></tr>
      </thead>
      <tbody>
        {categories.map((c) => (
          <tr key={c.id}>
            <td>{choiceLabel(c.id, c.label, lang)}</td>
            <td className="tiny muted">
              {isHourlyCategory(c.id) ? `${defaultHoursFor(c.id)} ${u.hours}` : `${minutesFor(c.id)} min`}
            </td>
            <td>
              {money(serviceFeeFor(c.id))}
              {isHourlyCategory(c.id) && <span className="tiny muted">{u.forBooking}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * What Safehubby pays the people who do the work, shown to them before they
 * apply rather than inside the application form.
 *
 * The rate was already published — it was just one click too deep. Somebody
 * deciding whether to apply is exactly who the number is for.
 */
export function PublicWorkerPay({ heading = true }: { heading?: boolean } = {}) {
  const { t, language } = useLanguage();
  const lang = language === "es" ? "es" : "en";
  const standard = DRIVER_RATE_CARD.standard;
  const pays = ERRAND_TIERS.map((tier) => errandPayoutCents(tier.id));
  return (
    <div className="stack" style={{ gap: 8 }}>
      {heading && <strong className="small">{t("pay.heading")}</strong>}

      <div className="card card-quiet stack" style={{ gap: 2 }}>
        <span className="tiny muted">{t("pay.assistants")}</span>
        <strong className="plan-price">{money(PA_HOURLY_RATE_CENTS)}<span className="tiny muted">{t("pay.perHour")}</span></strong>
        <span className="tiny muted">{t("pay.assistantsNote")}</span>
      </div>

      <div className="card card-quiet stack" style={{ gap: 2 }}>
        <span className="tiny muted">{t("pay.runners")}</span>
        <strong className="plan-price">
          {money(Math.min(...pays))} – {money(Math.max(...pays))}<span className="tiny muted">{t("pay.perErrand")}</span>
        </strong>
        <span className="tiny muted">{t("pay.runnersNote")}</span>
        <table className="pay-table">
          <tbody>
            {ERRAND_TIERS.map((tier) => (
              <tr key={tier.id}>
                <td>{localized(tier.label, lang)}</td>
                <td><strong>{money(errandPayoutCents(tier.id))}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card card-quiet stack" style={{ gap: 2 }}>
        <span className="tiny muted">{t("pay.drivers")}</span>
        <strong className="small">
          {t(standard.perMileCents === 0 && standard.perMinuteCents === 0 ? "pay.driverFlat" : "pay.driverLine")
            .replace("{base}", money(standard.baseCents))
            .replace("{mile}", money(standard.perMileCents))
            .replace("{minute}", money(standard.perMinuteCents))}
        </strong>
      </div>

      <p className="tiny muted" style={{ margin: 0 }}>{t("pay.note")}</p>
    </div>
  );
}
