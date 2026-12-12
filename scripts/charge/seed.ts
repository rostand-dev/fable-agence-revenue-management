/**
 * Jeu de données synthétique du test de charge (US-124).
 *
 *   npm run charge:seed -- --profil pilote|cent|cent-mono        (profils nommés, voir scripts/charge/config.ts)
 *   npm run charge:seed -- --proprietaires 10 --logements 10     (profil libre)
 *   options : --historique 730 (jours de réservations passées) · --audit 120 (événements d'audit par logement) · --echeances futur|dues
 *
 * Base dédiée : CHARGE_DATABASE_URL (défaut nuitsignal_charge sur localhost). Le nom de la base DOIT contenir « charge » et l'hôte être local.
 * La base est entièrement RÉINITIALISÉE à chaque lancement (schéma supprimé puis migrations rejouées) : ne jamais la partager.
 * « Propriétaire » = espace (tenant) avec son compte de connexion, comme dans l'application ; chaque espace reçoit M logements non-démo,
 * rattachés à une clé PriceLabs factice (faux serveur) : le planificateur les lit réellement.
 * Réutilise les modèles de démonstration du moteur (buildDemo : économie, stratégie, grille J+90, marché) et la vraie revue (runDailyReview) pour les dossiers.
 */
import pg from "pg";
import { CHARGE_PASSWORD, chargeEmail, chargeEnv, chargeDatabaseUrl, fakeKey, PROFILS, type Profil } from "./config";

const arg = (name: string, def?: string) => { const i = process.argv.indexOf("--" + name); return i >= 0 ? process.argv[i + 1] : def; };

/** Générateur pseudo-aléatoire déterministe (mulberry32) : deux seeds identiques donnent exactement les mêmes données. */
const prng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

async function resetDatabase(url: string) {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try { await pool.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;"); } finally { await pool.end(); }
}

async function main() {
  const named = arg("profil");
  const profil: Profil = named
    ? (PROFILS[named] ?? (() => { throw new Error(`Profil inconnu « ${named} » (${Object.keys(PROFILS).join(", ")}).`); })())
    : { nom: "libre", tenants: Number(arg("proprietaires", "1")), logements: Number(arg("logements", "2")), description: "Profil libre." };
  if (!Number.isInteger(profil.tenants) || profil.tenants < 1 || !Number.isInteger(profil.logements) || profil.logements < 1) throw new Error("--proprietaires et --logements : entiers ≥ 1.");
  const histDays = Number(arg("historique", "730")), auditPer = Number(arg("audit", "120")), dues = arg("echeances", "futur") === "dues";
  const url = chargeDatabaseUrl();
  Object.assign(process.env, chargeEnv());
  console.log(`[seed] profil « ${profil.nom} » : ${profil.tenants} propriétaire(s) × ${profil.logements} logement(s) — base ${new URL(url).pathname.slice(1)}`);
  const t0 = Date.now();
  await resetDatabase(url);

  // imports dynamiques : @/db lit DATABASE_URL à la première utilisation
  const { and, eq, sql } = await import("drizzle-orm");
  const { db, ensureMigrated, newId, schema } = await import("@/db");
  const { hashPassword } = await import("@/lib/auth");
  const { encryptSecret, secretHint } = await import("@/lib/secret");
  const { addDays, todayISO } = await import("@/lib/dates");
  const { buildDemo } = await import("@/lib/engine/demo");
  const { nightsOf } = await import("@/lib/reservations/nights");
  const { capabilitiesOf, capabilityFlags, PROVIDERS } = await import("@/lib/integrations/capabilities");
  const { ensureDefaultOwner } = await import("@/lib/services/portfolio");
  const { runDailyReview } = await import("@/lib/services/review");
  const { KNOWN_AUDIT_TYPES } = await import("@/lib/audit/log");
  const s = schema;

  await ensureMigrated();
  const now = new Date(), today = todayISO(now);
  const templates = buildDemo(today);
  const passwordHash = await hashPassword(CHARGE_PASSWORD);
  const caps = capabilityFlags({ isDemo: false, killSwitch: {} });
  const defaultCaps = Object.fromEntries(PROVIDERS.map((p) => [p, Object.fromEntries(capabilitiesOf(p).map((c) => [c.id, caps[c.id]]))]));
  const chunk = async <T,>(rows: T[], size: number, f: (part: T[]) => Promise<unknown>) => { for (let i = 0; i < rows.length; i += size) await f(rows.slice(i, i + size)); };
  const auditTypes = KNOWN_AUDIT_TYPES.filter((t) => /^(opportunity|action|property|integration|review|experiment|reservations)\./.test(t));
  const llmKey = "ci-fake-llm-key-0123456789";
  let nProps = 0, nResas = 0, nAudit = 0;

  for (let ti = 1; ti <= profil.tenants; ti++) {
    const tenantId = newId("tn"), userId = newId("usr"), suffix = `c${String(ti).padStart(3, "0")}qz`;
    await db.insert(s.tenants).values({ id: tenantId, name: `Propriétaire charge ${ti}` });
    await db.insert(s.users).values({ id: userId, tenantId, email: chargeEmail(ti), name: `Propriétaire charge ${ti}`, passwordHash });
    const ownerId = await ensureDefaultOwner(db, tenantId);
    for (const p of PROVIDERS) await db.insert(s.integrations).values({ id: newId("int"), tenantId, provider: p, capabilities: defaultCaps[p], lastSyncAt: p === "pricelabs" ? now : null, status: p === "pricelabs" ? "CONNECTED" : "NOT_CONNECTED", note: "Banc de charge : source factice." }).onConflictDoNothing();
    // clé de modèle factice du propriétaire : les agents interrogent le faux serveur LLM (même mécanisme que le compte de démo de la CI)
    const model = ["claude-haiku-5-5", "claude-sonnet-5-5"].map((id) => ({ id, name: id, createdAt: null }));
    const cred = { apiKeyEnc: encryptSecret(llmKey), keyHint: secretHint(llmKey), models: model, modelsFetchedAt: now, verifiedAt: now, updatedAt: now };
    await db.insert(s.llmCredentials).values({ tenantId, provider: "anthropic", ...cred });

    const key = fakeKey(suffix), listingId = `fake-1001-${suffix}`;
    const props: { id: string; days: ReturnType<typeof buildDemo>[number]["days"] }[] = [];
    for (let k = 0; k < profil.logements; k++) {
      const tpl = templates[(ti + k) % templates.length], rnd = prng(ti * 100003 + k * 7919 + 13), scale = 0.8 + rnd() * 0.5;
      const id = newId("prop"), name = `Logement ${String(ti).padStart(2, "0")}-${String(k + 1).padStart(3, "0")} (${tpl.name})`;
      const cents = (v: number | null | undefined) => (typeof v === "number" ? Math.round((v * scale) / 100) * 100 : v);
      const strategy = { ...tpl.strategy, basePriceCents: cents(tpl.strategy.basePriceCents), minPriceCents: cents(tpl.strategy.minPriceCents), maxPriceCents: cents(tpl.strategy.maxPriceCents) };
      const lastSync = { ok: true, at: now.toISOString(), reservationsSource: "PRICELABS", priceSource: "PRICELABS", days: 91, reservations: 0, marketDays: 91, gridRefreshedAt: `${today}T04:00:00Z`, currency: "EUR", pushEnabled: true };
      await db.insert(s.properties).values({
        id, tenantId, ownerId, name, city: tpl.city, kind: tpl.kind, bedrooms: tpl.bedrooms, capacity: tpl.capacity, status: "ACTIVE", isDemo: false, profile: tpl.profile, economics: tpl.economics, strategy, channelMarkups: [{ key: "airbnb", label: "Airbnb", pct: 15 }, { key: "booking", label: "Booking.com", pct: 12 }],
        pricelabs: { apiKeyEnc: encryptSecret(key), keyHint: secretHint(key), connectedAt: now.toISOString(), candidates: [{ id: listingId, pms: "superhote", name: "Annonce factice", city: tpl.city, bedrooms: tpl.bedrooms }], listingId, pms: "superhote", listingName: "Annonce factice", lastSync },
        createdAt: new Date(+now - (profil.logements - k) * 60000),
      });
      props.push({ id, days: tpl.days });

      // réservations : modèle (12 derniers mois + à venir) puis complément synthétique plus ancien, jusqu'à `histDays` jours de passé
      const resas: { externalId: string; channel: string; checkIn: string; checkOut: string; nights: number; grossRoomCents: number; cleaningCents: number; commissionCents: number; paymentFeeCents: number; bookedAt: string }[] = tpl.reservations.map((r, i) => ({ ...r, externalId: `CH-${ti}-${k}-${i}`, grossRoomCents: Math.round(r.grossRoomCents * scale) }));
      const oldest = resas.reduce((m, r) => (r.checkIn < m ? r.checkIn : m), addDays(today, -365));
      let cursor = addDays(today, -histDays);
      while (cursor < addDays(oldest, -4)) {
        cursor = addDays(cursor, Math.floor(-Math.log(1 - rnd()) * 1.8));
        const nights = [2, 2, 3, 3, 4, 5, 7][Math.floor(rnd() * 7)];
        if (addDays(cursor, nights) >= oldest) break;
        const ch = rnd() < 0.55 ? "AIRBNB" : rnd() < 0.8 ? "BOOKING" : "DIRECT";
        const nightly = Math.round(((tpl.strategy.basePriceCents ?? 11000) * scale * (0.85 + rnd() * 0.3)) / 100) * 100, gross = nightly * nights, pct = ch === "AIRBNB" ? 0.155 : ch === "BOOKING" ? 0.15 : 0;
        resas.push({ externalId: `CH-${ti}-${k}-h${resas.length}`, channel: ch, checkIn: cursor, checkOut: addDays(cursor, nights), nights, grossRoomCents: gross, cleaningCents: tpl.economics.cleaningFeeChargedCents ?? 5500, commissionCents: Math.round(gross * pct), paymentFeeCents: ch === "BOOKING" ? Math.round(gross * 0.014) : 0, bookedAt: addDays(cursor, -Math.round(rnd() * 30)) });
        cursor = addDays(cursor, nights);
      }
      const rows = resas.map((r) => ({ id: newId("res"), tenantId, propertyId: id, externalId: r.externalId, channel: r.channel, checkIn: r.checkIn, checkOut: r.checkOut, nights: r.nights, grossRoomCents: r.grossRoomCents, cleaningCents: r.cleaningCents, commissionCents: r.commissionCents, paymentFeeCents: r.paymentFeeCents, status: "CONFIRMED", bookedAt: r.bookedAt, source: "PRICELABS", commissionEstimated: false, paymentFeeEstimated: false }));
      await chunk(rows, 500, (part) => db.insert(s.reservations).values(part));
      const nights = rows.flatMap((r) => nightsOf({ status: "CONFIRMED", channel: r.channel, checkIn: r.checkIn, checkOut: r.checkOut, grossRoomCents: r.grossRoomCents, cleaningCents: r.cleaningCents, commissionCents: r.commissionCents, paymentFeeCents: r.paymentFeeCents }).map((n) => ({ reservationId: r.id, tenantId, propertyId: id, ...n })));
      await chunk(nights, 1000, (part) => db.insert(s.reservationNights).values(part));
      nResas += rows.length;

      // grille PriceLabs J+0 à J+90 et marché
      await db.insert(s.calendarDays).values(tpl.days.map((d) => ({ propertyId: id, tenantId, date: d.date, priceCents: cents(d.priceCents) ?? null, recommendedPriceCents: cents(d.priceCents) ?? null, sentPriceCents: d.state === "FREE" ? cents(d.priceCents) ?? null : null, minStay: d.minStay, state: d.state, rule: d.rule, observedAt: now })));
      await db.insert(s.marketDays).values(tpl.days.map((d) => ({ propertyId: id, tenantId, date: d.date, marketOccupancy: d.marketOccupancy, marketAdrCents: d.marketAdrCents, pricePercentile: d.pricePercentile, event: d.event, observedAt: now })));

      // journal d'audit : `auditPer` événements étalés sur la période de l'historique
      const evt = Array.from({ length: auditPer }, (_, i) => {
        const t = auditTypes[Math.floor(rnd() * auditTypes.length)], at = new Date(+now - Math.floor(rnd() * histDays * 86400000));
        return { id: newId("evt"), tenantId, actor: i % 3 === 0 ? `user:${userId}` : i % 3 === 1 ? "system" : "agent:direction", type: t, entity: "Property", entityId: id, summary: `Événement synthétique ${i + 1} sur ${name}.`, payload: { synthetic: true, n: i }, createdAt: at };
      });
      await chunk(evt, 1000, (part) => db.insert(s.auditEvents).values(part));
      nAudit += evt.length; nProps++;
    }
    // dossiers d'opportunité : la vraie revue du moteur sur les données synthétiques (voir le décompte final)
    await runDailyReview(tenantId, "SIGNUP");
    console.log(`[seed] espace ${ti}/${profil.tenants} prêt (${nProps} logements au total)`);
  }

  if (dues) {
    // le planificateur doit tout relire et revoir au prochain passage (mode « fond » du banc)
    await db.update(s.properties).set({ nextPricesAt: new Date(+now - 60000), nextReservationsAt: null, nextReviewAt: new Date(+now - 60000) });
  }
  await db.execute(sql`analyze`);
  const count = async (t: string) => Number(((await db.execute(sql.raw(`select count(*)::int as n from ${t}`))) as any).rows[0].n);
  const summary = { profil: profil.nom, proprietaires: profil.tenants, logementsParProprietaire: profil.logements, logements: await count("properties"), reservations: await count("reservations"), nuitsReservees: await count("reservation_nights"), joursCalendrier: await count("calendar_days"), joursMarche: await count("market_days"), dossiers: await count("opportunities"), actions: await count("revenue_actions"), evenementsAudit: await count("audit_events"), executionsAgents: await count("agent_runs"), echeances: dues ? "dues" : "futur", secondes: Math.round((Date.now() - t0) / 1000) };
  void eq; void and; void nResas; void nAudit;
  console.log("[seed] terminé " + JSON.stringify(summary));
  console.log("RESUME " + JSON.stringify(summary));
  process.exit(0);
}
main().catch((e) => { console.error("[seed] échec :", e instanceof Error ? e.message : e); process.exit(1); });
