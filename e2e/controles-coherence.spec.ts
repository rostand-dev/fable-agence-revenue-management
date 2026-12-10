import { Client } from "pg";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { expectNoHorizontalOverflow } from "./helpers/layout";
import { useCreated } from "./helpers/properties";
import { VERSION_COMPLETE } from "./helpers/view";

/** supprimés après chaque test */
const toRemove = useCreated();
// écrans réservés à l'ordinateur : testés en version complète à toutes les largeurs
test.use(VERSION_COMPLETE);

// US-054, lot 1 : contrôles automatiques de cohérence des réservations, affichés comme conseils dans la checklist de qualité.
// Les réservations de test sont écrites en base pour un logement créé par l'API : le jeu de démonstration n'est pas touché.
const CAPTURES = "/mnt/project-files/captures/us-054-coherence";
const uid = (info: TestInfo) => `${info.project.name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const KEYS = ["directOverlap", "doubleNights", "zeroAmount", "directBulk"] as const;

async function resa(c: Client, tenantId: string, propertyId: string, r: { id: string; channel?: string; checkIn?: string; checkOut?: string; gross?: number; status?: string; bookedAt?: string; nights?: number }) {
  await c.query(`insert into reservations (id, tenant_id, property_id, external_id, channel, check_in, check_out, nights, gross_room_cents, status, booked_at, source)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'SUPERHOTE')`,
  [`res-coh-${propertyId}-${r.id}`, tenantId, propertyId, r.id, r.channel ?? "BOOKING", r.checkIn ?? "2026-06-10", r.checkOut ?? "2026-06-13", r.nights ?? 3, r.gross ?? 30000, r.status ?? "CONFIRMED", r.bookedAt ?? "2026-05-01"]);
}

async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: `${CAPTURES}/${info.project.name}-${name}.png`, fullPage: true }).catch(() => undefined);
}

test("Contrôles de cohérence : alertes conseil dans la checklist de qualité, détail sans donnée personnelle, lien vers les écarts, non bloquant", async ({ page }, info) => {
  test.skip(!process.env.DATABASE_URL, "Réservations écrites en base : DATABASE_URL requis.");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const res = await page.request.post("/api/v1/properties", { data: { name: `Cohérence ${uid(info)}`, city: "Lille", kind: "T2", bedrooms: 2 } });
  const id = toRemove.property((await res.json()).id as string);
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    const { rows: [p] } = await c.query("select tenant_id from properties where id = $1", [id]);
    const t = p.tenant_id as string;
    // 1. fiche « Direct » sur un séjour Booking (mêmes dates) + une annulée sur les mêmes dates (ne compte pas)
    await resa(c, t, id, { id: "B-1" });
    await resa(c, t, id, { id: "D-1", channel: "DIRECT", gross: 28000 });
    await resa(c, t, id, { id: "D-ANNULEE", channel: "DIRECT", status: "CANCELLED", checkIn: "2026-06-11", checkOut: "2026-06-12", nights: 1 });
    // départ = arrivée suivante : pas un chevauchement
    await resa(c, t, id, { id: "A-SUITE", channel: "AIRBNB", checkIn: "2026-06-13", checkOut: "2026-06-15", nights: 2 });
    // 2. réservation Airbnb à 0 € (blocage probable)
    await resa(c, t, id, { id: "A-ZERO", channel: "AIRBNB", checkIn: "2026-08-01", checkOut: "2026-08-04", nights: 3, gross: 0, status: "BLOCKED" });
    // 3. dix fiches « Direct » créées le même jour, sans rapport avec les autres dates
    for (let k = 1; k <= 10; k++) await resa(c, t, id, { id: `MASSE-${k}`, channel: "DIRECT", checkIn: `2026-09-${String(k).padStart(2, "0")}`, checkOut: `2026-09-${String(k + 1).padStart(2, "0")}`, nights: 1, bookedAt: "2025-12-03" });
  } finally { await c.end(); }

  // API : trois conseils (la fiche Direct recouvre aussi des nuits confirmées deux fois), jamais bloquants
  const q = await (await page.request.get(`/api/v1/properties/${id}/quality`)).json();
  for (const k of ["directOverlap", "doubleNights", "zeroAmount", "directBulk"]) expect(q.warnings, k).toContain(k);
  expect(q.blockers).not.toEqual(expect.arrayContaining([...KEYS]));
  const overlap = q.items.find((i: { key: string }) => i.key === "directOverlap");
  expect(overlap).toMatchObject({ severity: "ADVISORY", ok: false });
  expect(overlap.finding.lines.map((l: { externalId: string }) => l.externalId).sort()).toEqual(["B-1", "D-1"]); // ni l'annulée, ni le départ = arrivée
  expect(JSON.stringify(q)).not.toMatch(/guest|voyageur|email/i);

  // page de la checklist
  await page.goto(`/logements/${id}/qualite`);
  await expect(page.getByRole("heading", { level: 1, name: "Checklist de qualité" })).toBeVisible();
  for (const k of KEYS) await expect(page.getByTestId(`quality-${k}`), k).toHaveAttribute("data-ok", "false");
  const row = page.getByTestId("quality-directOverlap");
  await expect(row).toContainText("1 fiche « Direct » recouvre un séjour d'une plateforme");
  await expect(row).toContainText("à surveiller");
  const lines = page.getByTestId("quality-directOverlap-lines");
  await expect(lines).toContainText("réf. B-1");
  await expect(lines).toContainText("réf. D-1");
  await expect(lines).toContainText("Booking.com");
  await expect(lines).toContainText("Direct");
  await expect(lines).toContainText("280"); // montant de la fiche « Direct »
  await expect(lines).not.toContainText("D-ANNULEE");
  await expect(lines).not.toContainText("A-SUITE");
  await expect(page.getByTestId("quality-zeroAmount-lines")).toContainText("réf. A-ZERO");
  await expect(page.getByTestId("quality-directBulk")).toContainText("10 fiches « Direct » créées le même jour (10 le 3 décembre 2025)");
  await expect(page.getByTestId("quality-directBulk-lines")).toContainText("réf. MASSE-1");
  await expect(page.getByTestId("quality-doubleNights")).toContainText("nuits vendues plusieurs fois");
  // les conseils ne se comptent pas parmi les points bloquants
  await expect(page.getByTestId("quality-status")).toContainText(`${q.blockers.length} point${q.blockers.length > 1 ? "s" : ""} bloquant${q.blockers.length > 1 ? "s" : ""}`); // le nombre de points bloquants ne compte aucun conseil
  await expectNoHorizontalOverflow(page, "/qualite avec alertes");
  await shot(page, info, "qualite-alertes");

  // sans SuperHote rattaché, l'écran des écarts n'a rien à comparer : aucun lien
  await expect(row.getByRole("link", { name: "Comparer SuperHote et PriceLabs" })).toHaveCount(0);
  await expect(page.getByTestId("quality-zeroAmount").getByRole("link", { name: "Comparer SuperHote et PriceLabs" })).toHaveCount(0);

  // SuperHote rattaché : le lien apparaît et mène à l'écran des écarts de réservations
  const c3 = new Client({ connectionString: process.env.DATABASE_URL }); await c3.connect();
  try { await c3.query(`update properties set superhote = '{"rentalId":"coh-rental"}'::jsonb where id = $1`, [id]); } finally { await c3.end(); }
  await page.goto(`/logements/${id}/qualite`);
  await row.getByRole("link", { name: "Comparer SuperHote et PriceLabs" }).click();
  await expect(page).toHaveURL(new RegExp(`/logements/${id}/ecarts-reservations$`));
  await expect(page.getByRole("heading", { level: 1, name: /SuperHote face à PriceLabs/ })).toBeVisible();
  await expectNoHorizontalOverflow(page, "/ecarts-reservations");

  // page des validations : la ligne du rapprochement bloquant est inchangée
  await page.goto(`/logements/${id}/validations`);
  await expect(page.getByTestId("validation-reconciliation")).toBeVisible();
  await expectNoHorizontalOverflow(page, "/validations");
  await shot(page, info, "validations");

  // correction : la fiche « Direct » en double est annulée, les alertes qui en dépendent disparaissent
  const c2 = new Client({ connectionString: process.env.DATABASE_URL }); await c2.connect();
  try { await c2.query("update reservations set status = 'CANCELLED' where property_id = $1 and external_id = 'D-1'", [id]); } finally { await c2.end(); }
  await page.goto(`/logements/${id}/qualite`);
  await expect(page.getByTestId("quality-directOverlap")).toHaveAttribute("data-ok", "true");
  await expect(page.getByTestId("quality-directOverlap")).toContainText("Aucune fiche « Direct » ne recouvre");
  await expect(page.getByTestId("quality-doubleNights")).toHaveAttribute("data-ok", "true");
  await expect(page.getByTestId("quality-zeroAmount")).toHaveAttribute("data-ok", "false");
  await expectNoHorizontalOverflow(page, "/qualite corrigée");
  await shot(page, info, "qualite-corrigee");
  expect(errors, errors.join("\n")).toEqual([]);
});

test("Contrôles de cohérence : aucune réservation douteuse, quatre conseils satisfaits ; fiche écartée sans alerte", async ({ page }, info) => {
  test.skip(!process.env.DATABASE_URL, "Réservations écrites en base : DATABASE_URL requis.");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const res = await page.request.post("/api/v1/properties", { data: { name: `Cohérence ok ${uid(info)}`, city: "Lille", kind: "T2", bedrooms: 2 } });
  const id = toRemove.property((await res.json()).id as string);
  await page.goto(`/logements/${id}/qualite`);
  for (const k of KEYS) { await expect(page.getByTestId(`quality-${k}`), k).toHaveAttribute("data-ok", "true"); await expect(page.getByTestId(`quality-${k}-lines`)).toHaveCount(0); }
  await expectNoHorizontalOverflow(page, "/qualite sans alerte");

  // fiche « Direct » écartée par le propriétaire (confirmation d'après relevé) : plus d'alerte
  const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
  try {
    const { rows: [p] } = await c.query("select tenant_id from properties where id = $1", [id]);
    const t = p.tenant_id as string;
    await resa(c, t, id, { id: "B-9" });
    await resa(c, t, id, { id: "D-9", channel: "DIRECT", status: "DUPLICATE" });
    await page.goto(`/logements/${id}/qualite`);
    await expect(page.getByTestId("quality-directOverlap")).toHaveAttribute("data-ok", "false");
    await c.query(`insert into statement_confirmations (id, tenant_id, property_id, external_id, channel, reference, kind, tax_cents, check_in, check_out, line_amount_cents, source_status, source_gross_room_cents, replaced, confirmed_by, confirmed_by_name)
      values ($1, $2, $3, 'releve:BOOKING:9000000099', 'BOOKING', '9000000099', 'ADDED', 0, '2026-06-10', '2026-06-13', 30000, 'CONFIRMED', 0, $4::jsonb, 'e2e', 'Test')`,
    [`stc-coh-${id}`, t, id, JSON.stringify({ externalId: "D-9", grossRoomCents: 30000, cleaningCents: null })]);
    await page.goto(`/logements/${id}/qualite`);
    await expect(page.getByTestId("quality-directOverlap")).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("quality-directOverlap-lines")).toHaveCount(0);
    await expectNoHorizontalOverflow(page, "/qualite fiche écartée");
    await shot(page, info, "qualite-fiche-ecartee");
  } finally { await c.end(); }
  expect(errors, errors.join("\n")).toEqual([]);
});
