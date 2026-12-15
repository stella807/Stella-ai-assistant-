import { CLUB_EXPERIENCES, CLUB_MONTHLY_DUES_CENTS, CLUB_PREMIUM_CREDIT_CENTS } from "@safehubby/core";
import { useLanguage } from "../i18n.tsx";
import { money } from "../money.ts";

/**
 * The Wingman Club for a visitor who has not signed up: price, the monthly
 * gift box, and a join button. It is its own membership, so it needs no PA
 * plan; joining starts with a free account. Shown first on the landing page
 * and again with the prices.
 */
export function WingmanClubCard({ onJoin }: { onJoin: () => void }) {
  const { t } = useLanguage();
  return (
    <section className="card card-lead stack glow-border" aria-label={t("wingman.title")}>
      <h2>{t("wingman.title")}</h2>
      <p className="small muted" style={{ margin: 0 }}>{t("wingman.publicBlurb").replace("{amount}", money(CLUB_MONTHLY_DUES_CENTS))}</p>
      <img src="/img/wingman-gift-box.jpg" alt={t("wingman.giftBoxAlt")}
        style={{ width: "100%", height: "auto", borderRadius: 12, display: "block" }} />
      <p className="small" style={{ margin: 0 }}>{t("wingman.giftBox")}</p>
      <p className="tiny muted" style={{ margin: 0 }}>{t("wingman.publicHow")}</p>
      <button className="btn btn-primary btn-block" onClick={onJoin}>{t("wingman.publicCta")}</button>
    </section>
  );
}

/** What the club does through the year, for a visitor deciding before any account exists. */
export function WingmanClubRotation() {
  const { t } = useLanguage();
  return (
    <section className="card stack" aria-label={t("wingman.rotationTitle")}>
      <h3 style={{ margin: 0 }}>{t("wingman.rotationTitle")}</h3>
      <ul className="stack" style={{ gap: 4, margin: 0, paddingLeft: 18 }}>
        {CLUB_EXPERIENCES.map((e) => <li key={e.id} className="small">{e.emoji} {e.label}</li>)}
      </ul>
      <p className="tiny muted" style={{ margin: 0 }}>
        {t("wingman.rotationNote").replace("{amount}", money(CLUB_MONTHLY_DUES_CENTS)).replace("{credit}", money(CLUB_PREMIUM_CREDIT_CENTS))}
      </p>
    </section>
  );
}
