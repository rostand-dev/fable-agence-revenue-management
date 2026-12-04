"use client";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isActive, type JobView } from "@/lib/jobs/types";
import { announce, toast } from "@/lib/toasts";
import { Icon } from "./Icon";

/** Événement qui dit à l'écran qu'une tâche vient d'être lancée : il relit l'avancement sans attendre. */
const POKE = "ns:jobs";
export const pokeJobs = () => { if (typeof window !== "undefined") window.dispatchEvent(new Event(POKE)); };

const JobsContext = createContext<JobView[]>([]);
export const useJobs = () => useContext(JobsContext);

/**
 * Suit les tâches lancées par la personne, sur n'importe quelle page : tant qu'une tâche est active, l'avancement est relu à intervalle régulier
 * (JOBS_POLL_INTERVAL_MS, sans connexion permanente) ; la fin de chaque tâche s'annonce une fois par notification, puis la page est rafraîchie.
 * Au chargement, une fin non encore annoncée (tâche terminée pendant l'absence) s'annonce aussitôt.
 */
export function JobsProvider({ initial, pollMs, children }: { initial: JobView[]; pollMs: number; children: React.ReactNode }) {
  const router = useRouter();
  const [jobs, setJobs] = useState<JobView[]>(initial);
  const announced = useRef(new Set<string>()), active = useRef(new Set(initial.filter((j) => isActive(j.status)).map((j) => j.id)));
  const apply = useCallback((next: JobView[]) => {
    const ended = next.filter((j) => !isActive(j.status) && !announced.current.has(j.id));
    for (const j of ended) {
      announced.current.add(j.id);
      active.current.delete(j.id);
      toast(j.isError ? { kind: "error", text: j.message ?? "La tâche a échoué." } : { text: j.message ?? "Tâche terminée." });
    }
    // une tâche suivie qui n'apparaît plus : sa fin a été annoncée ailleurs (autre appareil) ; la page doit tout de même montrer son résultat
    const nowActive = new Set(next.filter((j) => isActive(j.status)).map((j) => j.id));
    const vanished = [...active.current].filter((id) => !nowActive.has(id) && !next.some((j) => j.id === id));
    vanished.forEach((id) => active.current.delete(id));
    nowActive.forEach((id) => active.current.add(id));
    setJobs(next.filter((j) => isActive(j.status)));
    if (ended.length) {
      // l'annonce est faite : plus jamais redite, ni ici ni sur un autre appareil
      void fetch("/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: ended.map((j) => j.id) }) }).catch(() => {});
    }
    if (ended.length || vanished.length) router.refresh();
  }, [router]);
  // une réponse plus ancienne que la dernière appliquée est ignorée, et une relecture n'est pas lancée par-dessus une autre
  const sent = useRef(0), applied = useRef(0), loading = useRef(false);
  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    const n = ++sent.current;
    try {
      const r = await fetch("/api/jobs", { cache: "no-store" });
      if (r.ok) { const body = (await r.json()) as { jobs: JobView[] }; if (n > applied.current) { applied.current = n; apply(body.jobs); } }
    } catch { /* réseau coupé : on réessaie au prochain passage */ }
    finally { loading.current = false; }
  }, [apply]);
  // fins déjà connues au chargement de la page
  useEffect(() => { apply(initial); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = jobs.length > 0;
  // annonce vocale (région permanente du Toaster) : démarrage, puis chaque changement d'étape
  const spoken = jobs.map((j) => `${j.label} : ${j.status === "QUEUED" ? "en attente" : `étape ${Math.max(0, j.stepIndex) + 1} sur ${Math.max(1, j.steps.length)}, ${j.steps[Math.max(0, j.stepIndex)] ?? ""}`}`).join(". ");
  useEffect(() => { announce(spoken); return () => announce(""); }, [spoken]);
  useEffect(() => {
    const poke = () => { void load(); };
    const back = () => { if (document.visibilityState === "visible") poke(); };
    window.addEventListener(POKE, poke);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener(POKE, poke); document.removeEventListener("visibilitychange", back); };
  }, [load]);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, pollMs);
    return () => clearInterval(t);
  }, [busy, pollMs, load]);
  return <JobsContext.Provider value={jobs}>{children}</JobsContext.Provider>;
}

/** Panneau de progression : une carte par tâche active, avec ses étapes. On peut quitter la page, la fin est annoncée où que l'on soit. */
export function JobsPanel() {
  const jobs = useJobs();
  const box = useRef<HTMLElement>(null), shown = jobs.length > 0;
  // la hauteur réelle du bandeau est publiée (--jobs-h) : les éléments collants de la page se placent sous lui, comme sous la barre de titre
  useLayoutEffect(() => {
    const el = box.current, root = document.documentElement;
    if (!el) return;
    const sync = () => root.style.setProperty("--jobs-h", `${el.offsetHeight}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => { ro.disconnect(); root.style.setProperty("--jobs-h", "0px"); };
  }, [shown]);
  if (!shown) return null;
  return (
    <aside ref={box} className="jobs-panel" aria-label="Tâches en arrière-plan" data-testid="taches-panneau">
      {jobs.map((j) => <JobCard key={j.id} job={j} />)}
    </aside>
  );
}

function JobCard({ job }: { job: JobView }) {
  const queued = job.status === "QUEUED";
  const total = Math.max(1, job.steps.length);
  const done = queued ? 0 : Math.max(0, job.stepIndex);
  return (
    <section className="job-card" data-testid="tache" data-status={job.status} data-step={job.stepIndex}>
      <p className="job-title"><Icon name="spin" spinning /><strong>{job.label}</strong>{queued && <span className="job-queued">En attente de démarrage…</span>}</p>
      {/* barre par étapes : les étapes finies sont acquises, celle en cours pulse (le serveur ne dit pas où il en est à l'intérieur) */}
      <div className="job-bar" role="progressbar" aria-label={`${job.label} : étape ${done + 1} sur ${total}`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <span style={{ width: `${Math.round(((done + 0.5) / total) * 100)}%` }} className="job-bar-wait" />
      </div>
      <ol className="job-steps">
        {job.steps.map((s, i) => <li key={s} data-state={i < done ? "done" : i === done && !queued ? "current" : "todo"} aria-current={i === done && !queued ? "step" : undefined}>{s}</li>)}
      </ol>
      <p className="job-help">Vous pouvez quitter cette page : la fin vous sera annoncée où que vous soyez.</p>
    </section>
  );
}
