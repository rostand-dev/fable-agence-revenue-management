"use client";
import Link from "next/link";
import { PROPERTY_STATUS } from "@/lib/labels";
import type { NavProperty } from "@/lib/nav";
import type { SkeletonKind } from "@/lib/skeletons";
import { Icon, Logo } from "./Icon";
import { TabletNav, useScreen } from "./Shell";
import { DemoStrip } from "./DemoStrip";

/**
 * Silhouette d'un écran pendant son chargement (components/NavScreen) : même barre de titre, même fil d'Ariane, mêmes grands blocs
 * que la page, pour que son arrivée ne déplace rien. Les titres connus d'avance sont écrits ; le reste est un bloc neutre.
 */
const COCKPIT = { label: "Cockpit", href: "/" };
/** Fil d'Ariane de chaque écran ; `""` : écrit par la page, remplacé ici par un bloc neutre. */
const CRUMBS: Record<SkeletonKind, { label: string; href?: string }[]> = {
  opportunites: [{ label: "Opportunités" }],
  tableau: [{ label: "Tableau de bord" }],
  logement: [{ label: "Logements", href: "/logements" }, { label: "" }],
  dossier: [{ label: "Opportunités", href: "/" }, { label: "" }],
  historique: [{ label: "Historique" }],
  integrations: [{ label: "Paramètres", href: "/parametres" }, { label: "Intégrations" }],
};

/**
 * Texte de gabarit, invisible sur un fond neutre : sur téléphone, la barre de titre passe à la ligne selon la longueur du titre et du
 * sous-titre. Une longueur proche de celle de la page évite qu'elle change de hauteur à son arrivée.
 */
const Ghost = ({ children }: { children: string }) => <span className="sk sk-text" aria-hidden="true">{children}</span>;
const SUB_DOSSIER = "PB-00 · ouvert le 00 mois 2026, 00:00 · 00 mois → 00 mois 2026 · 0 nuits";
/** Sous-titres de la fiche : les mêmes que ceux de la page, tirés de la liste du menu. */
const propertySub = (p: NavProperty) => `${[p.kind, p.city].filter(Boolean).join(" · ") || "dossier en cours de saisie"} · stratégie v${p.strategyVersion}`;
const pocketPropertySub = (p: NavProperty) => [(PROPERTY_STATUS[p.status] ?? PROPERTY_STATUS.ONBOARDING)[0], `stratégie v${p.strategyVersion}`, p.isDemo && "démo"].filter(Boolean).join(" · ");

/** Titre et sous-titre : écrits quand ils sont connus d'avance, de même longueur sinon. */
function heading(kind: SkeletonKind, pocket: boolean, code: string, p: NavProperty | undefined, usualName: string): { title: React.ReactNode; sub: React.ReactNode } {
  switch (kind) {
    case "opportunites": return { title: "Opportunités", sub: <Ghost>Revue du 0 déc. 2026, 00:00 · 0 logements</Ghost> };
    case "tableau": return { title: "Tableau de bord", sub: <Ghost>{pocket ? "Revue du 0 déc. 2026, 00:00" : "0 logements"}</Ghost> };
    case "historique": return { title: "Historique", sub: pocket ? "Dernières décisions" : "Actions, mesures et journal d'audit" };
    case "integrations": return { title: "Intégrations", sub: "Capacités réelles de chaque connexion" };
    case "logement": return { title: p?.name || <Ghost>{usualName}</Ghost>, sub: p ? propertySub(p) : <Ghost>T0 · Nom de la ville · stratégie v0</Ghost> };
    case "dossier": return { title: <>Dossier {code} · <Ghost>{usualName}</Ghost></>, sub: <Ghost>{SUB_DOSSIER}</Ghost> };
  }
}

const Bar = ({ w = "100%", h = 14 }: { w?: number | string; h?: number }) => <span className="sk" style={{ width: w, height: h }} />;
const Cards = ({ n, h }: { n: number; h: number }) => <>{Array.from({ length: n }, (_, i) => <span key={i} className="sk sk-card" style={{ height: h }} />)}</>;
const Head = () => <div className="page-head"><Bar w="min(420px, 80%)" h={26} /><Bar w="min(620px, 100%)" /></div>;
const Metrics = () => <div className="synth sk-gap"><Cards n={4} h={104} /></div>;

function Body({ kind, demoData }: { kind: SkeletonKind; demoData: boolean }) {
  if (kind === "opportunites") return <>{demoData && <div className="mode-strip" style={{ marginBottom: 20 }}><Bar w="min(620px, 100%)" h={20} /></div>}<Head /><Metrics /><div className="sk-stack"><Bar w={260} h={20} /><Bar h={44} /><Cards n={2} h={320} /></div></>;
  if (kind === "tableau") return <><Head /><Metrics /><div className="sk-stack"><Cards n={2} h={240} /></div></>;
  if (kind === "logement") return <div className="sk-stack"><span className="sk sk-card" style={{ height: 132 }} /><Bar h={44} /><Cards n={2} h={220} /></div>;
  if (kind === "dossier") return <><Head /><div className="sk-stack"><Bar h={72} /><Cards n={2} h={260} /></div></>;
  if (kind === "historique") return <><Head /><div className="sk-stack"><Cards n={1} h={280} /><Bar h={44} /><Cards n={1} h={280} /></div></>;
  return <><Head /><div className="sk-stack"><Cards n={3} h={200} /></div></>;
}

function PocketBody({ kind, demoData }: { kind: SkeletonKind; demoData: boolean }) {
  return (
    <div className="pk-screen">
      {demoData && <div className="mode-strip pk-demo"><Bar h={20} /></div>}
      {(kind === "opportunites" || kind === "tableau") && <div className="pk-head"><Bar w={180} h={24} /><Bar w={90} /></div>}
      {kind === "opportunites" ? <><Bar h={44} /><Cards n={3} h={220} /></> : kind === "dossier" ? <><Bar w="85%" h={26} /><Cards n={1} h={260} /><Cards n={2} h={110} /></> : <Cards n={4} h={140} />}
    </div>
  );
}

/** En-tête du dossier et de la fiche en mode poche : le retour est utilisable avant l'arrivée de la page. */
function PocketHeader({ kind, code, p, usualName }: { kind: "dossier" | "logement"; code: string; p: NavProperty | undefined; usualName: string }) {
  const dossier = kind === "dossier";
  const title = <div className="topbar-title">{p?.name || <Ghost>{usualName}</Ghost>}</div>;
  return (
    <header className={`topbar pk-topbar ${dossier ? "pk-dossier-head" : "pk-prop-top"}`}>
      <Link href={dossier ? "/" : "/logements"} className="btn btn-ghost pk-back" aria-label={dossier ? "Retour aux opportunités" : "Retour aux logements"}><Icon name="back" /></Link>
      {/* même ordre que les vrais en-têtes : code puis nom pour le dossier, nom puis état pour la fiche */}
      <div>{dossier
        ? <><div className="topbar-sub pk-code">{code} · <Ghost>PB-00</Ghost></div>{title}</>
        : <>{title}<div className="topbar-sub">{p ? pocketPropertySub(p) : <Ghost>Actif · stratégie v0</Ghost>}</div></>}</div>
      <div className="pk-head-pill" aria-hidden="true">{dossier ? <span className="state"><Ghost>À arbitrer</Ghost></span> : <span className="pk-arbitrer is-none sk-hidden">0 à arbitrer</span>}</div>
    </header>
  );
}

export function PageSkeleton({ kind, id, code = "" }: { kind: SkeletonKind; /** logement d'une fiche */ id?: string; /** code d'un dossier */ code?: string }) {
  const { pocket, demo, signup, properties } = useScreen();
  // le menu connaît déjà le logement de la fiche, l'adresse le code du dossier
  const p = kind === "logement" ? properties.find((x) => x.id === id) : undefined;
  // logement d'un dossier, inconnu à ce stade : le plus long des noms donne la longueur de gabarit
  const usualName = properties.reduce((a, x) => (x.name.length > a.length ? x.name : a), "Nom du logement");
  const { title, sub } = heading(kind, pocket, code, p, usualName);
  // données de démonstration : la page les annonce par un bandeau, dont la place est réservée
  const demoData = !demo && kind === "opportunites" && properties.some((p) => p.isDemo);
  // mode poche : le dossier et la fiche ont leur propre en-tête
  const own = pocket && (kind === "dossier" || kind === "logement");
  const all = [COCKPIT, ...CRUMBS[kind]];
  return (
    <>
      {own ? <PocketHeader kind={kind as "dossier" | "logement"} code={code} p={p} usualName={usualName} /> : (
        <header className="topbar">
          <Link className="brand brand-compact" href="/" aria-label="NuitSignal — accueil"><Logo width={150} /></Link>
          <div>
            <p className="topbar-title">{title}</p>
            <p className="topbar-sub">{sub}</p>
          </div>
          {/* places réservées, masquées sur téléphone comme les boutons de la page */}
          <div className="user-menu" aria-hidden="true">
            {kind === "dossier" && <span className="state"><Ghost>À arbitrer</Ghost></span>}
            <span className="btn btn-ghost btn-sm glossary-link sk-hidden"><Icon name="glossary" /><span className="glossary-link-label">Glossaire</span></span>
            <span className="logout-form sk-hidden"><span className="btn btn-ghost btn-sm"><Icon name="logout" /></span></span>
          </div>
        </header>
      )}
      <TabletNav />
      {!own && (
        <nav className="crumbs" aria-label="Fil d'Ariane">
          <ol>
            {all.map((c, i) => {
              const last = i === all.length - 1, root = i === 0;
              const label = c.label || (kind === "dossier" ? `Dossier ${code}` : p?.name) || <Bar w={110} h={12} />;
              const inner = <>{root && <Icon name="home" />}{label}</>;
              return <li key={i}>{last ? <span aria-current="page">{inner}</span> : <Link className={root ? "crumb-root" : ""} href={c.href!}>{inner}</Link>}</li>;
            })}
          </ol>
        </nav>
      )}
      <div className="content" data-skeleton={kind} aria-busy="true">
        {demo && <DemoStrip signup={signup} poche={pocket} />}
        <div aria-hidden="true">{pocket ? <PocketBody kind={kind} demoData={demoData} /> : <Body kind={kind} demoData={demoData} />}</div>
      </div>
    </>
  );
}
