import type { FormState } from "@/components/forms";
import { enqueue, type JobInput } from "@/lib/services/jobs";
import { JOB_LAUNCHED } from "./types";

/** Met la tâche en file et répond aussitôt : le bouton n'attend pas la fin. `job` prévient l'écran qu'il doit suivre l'avancement. */
export async function launch(j: JobInput): Promise<FormState> {
  const r = await enqueue(j);
  return r.ok ? { ok: JOB_LAUNCHED[j.type], job: true } : { error: r.reason };
}
