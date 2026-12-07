import { closeSourceBrowser } from "../src/lib/http/browser-fallback";
import { closeSoldTextWorker } from "../src/lib/property-lifecycle/assets/sold-text";
import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { LifecycleCapacityPause, LifecycleJobQueue, type LifecycleJobType } from "../src/lib/property-lifecycle/jobs/queue";
import { AgencySourceUnavailable, runLifecycleWorkerOnce } from "../src/lib/property-lifecycle/jobs/worker";
import { enqueueDueKnownMarketVerifiers } from "../src/lib/property-lifecycle/external/scheduling";

/**
 * Remote scheduler and queue drainer for the Property Lifecycle jobs.
 *
 * The local worker script refuses non-loopback hosts on purpose. This entry point
 * keeps that refusal deliberate: the caller names the project ref it intends to
 * operate on and the ref must match the configured Supabase URL.
 *
 *   --enqueue=SYNC_ALL          queue a job and exit
 *   --drain                     claim and execute ready jobs until a bound is hit
 *   --max-seconds=N             wall-clock bound for the drain (default 3000)
 *   --max-jobs=N                job-count bound for the drain (default 200)
 */
function remoteConfiguration(): { url: string; key: string; ref: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Configurazione Supabase mancante.");

  const argument = process.argv.find((value) => value.startsWith("--confirm-project="));
  const confirmed = argument?.slice("--confirm-project=".length).trim();
  if (!confirmed) {
    throw new Error("Richiesto --confirm-project=<ref> per operare sul database remoto.");
  }
  const ref = new URL(url).hostname.split(".")[0];
  if (ref !== confirmed) {
    throw new Error(
      `Project ref confermato (${confirmed}) diverso da quello configurato (${ref}). Interrotto.`,
    );
  }
  return { url, key, ref };
}

function flag(name: string): string | null {
  const argument = process.argv.find((value) => value.startsWith(`--${name}=`));
  return argument ? argument.slice(name.length + 3).trim() : null;
}

function numericFlag(name: string, fallback: number): number {
  const raw = flag(name);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} non valido.`);
  return value;
}

/**
 * A slot key keeps repeated scheduler invocations from stacking duplicate work:
 * the queue rejects a second active job with the same dedupe key.
 */
function slotKey(jobType: LifecycleJobType): string {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (jobType === "SYNC_ALL") {
    return `scheduler:${jobType}:${day}:h${String(now.getUTCHours()).padStart(2, "0")}`;
  }
  return `scheduler:${jobType}:${day}`;
}

/**
 * A full deep sync walks every gallery in the market and does not fit a single
 * scheduled run, so the deep pass rotates: one agency per day, ordered by slug,
 * which gives every agency a deep sync roughly once a week.
 */
async function rotatedAgency(db: SupabaseClient): Promise<{ id: string; slug: string }> {
  const { data, error } = await db
    .from("agencies")
    .select("id,slug")
    .eq("enabled", true)
    .order("slug");
  if (error) throw new Error(error.message);
  const agencies = (data ?? []) as { id: string; slug: string }[];
  if (agencies.length === 0) throw new Error("Nessuna agenzia abilitata.");
  const dayNumber = Math.floor(Date.now() / 86_400_000);
  return agencies[dayNumber % agencies.length];
}

async function enqueue(db: SupabaseClient, jobType: LifecycleJobType): Promise<void> {
  const queue = new LifecycleJobQueue(db);
  const rotate = process.argv.includes("--agency-rotation");
  const specific=flag('agency');
  if(specific&&rotate)throw Error('Choose an agency or rotation');
  if(specific&&!['SYNC_AGENCY','DEEP_SYNC_AGENCY'].includes(jobType))throw Error('Named agency requires an agency sync job');
  if(['SYNC_AGENCY','DEEP_SYNC_AGENCY'].includes(jobType)&&!specific&&!rotate)throw Error('Agency sync requires --agency=<slug> or --agency-rotation');
  let agency=rotate?await rotatedAgency(db):null;
  if(specific){const selected=await db.from('agencies').select('id,slug').eq('slug',specific).eq('enabled',true).single();if(selected.error||!selected.data)throw Error('Agency unavailable or retired');agency=selected.data;}
  const job = await queue.enqueue({
    jobType,
    agencyId: agency?.id ?? null,
    priority: specific?100:jobType === "SYNC_ALL" ? 10 : 5,
    dedupeKey: agency ? `${slotKey(jobType)}:${agency.slug}` : slotKey(jobType),
    // run_after comes from this client's clock while the queue compares it to the
    // database clock. Enqueueing at "now" leaves the job unclaimable for the
    // drain that follows in the same second, so backdate it past any skew.
    runAfter: new Date(Date.now() - 60_000).toISOString(),
  });
  console.info(
    JSON.stringify({
      action: "enqueue",
      jobType,
      agencySlug: agency?.slug ?? null,
      jobId: job.id,
      status: job.status,
    }),
  );
}

async function drain(db: SupabaseClient): Promise<void> {
  const maxSeconds = numericFlag("max-seconds", 3_000);
  const maxJobs = numericFlag("max-jobs", 200);
  const deadline = Date.now() + maxSeconds * 1_000;
  const workerId = `remote-${process.pid}-${randomUUID().slice(0, 8)}`;

  let executed = 0;
  let failed = 0;
  let deferred = 0;
  let capacityPaused = 0;
  const unavailable: string[] = [];
  while (executed+failed+deferred+capacityPaused+unavailable.length < maxJobs && Date.now() < deadline) {
    let didWork: Awaited<ReturnType<typeof runLifecycleWorkerOnce>>;
    try {
      didWork = await runLifecycleWorkerOnce(workerId, { db, capacityPaused: capacityPaused > 0 });
    } catch (error) {
      if (error instanceof AgencySourceUnavailable) {
        unavailable.push(error.message);
        console.warn(`::warning::${error.message}`);
        continue;
      }
      // The queue already recorded the retry/dead-letter transition for this job.
      failed += 1;
      console.error(`[drain] job fallito: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!didWork) break;
    if (didWork === "CAPACITY_PAUSED") {
      if (capacityPaused === 0) console.warn(`::warning::${new LifecycleCapacityPause().message}`);
      capacityPaused += 1;
      continue;
    }
    if(didWork === "DEFERRED"){deferred+=1;continue;}
    executed += 1;
    console.error(`[drain] job ${executed} completato`);
  }
  console.info(
    JSON.stringify({ action: "drain", workerId, executed, failed, deferred, capacityPaused, unavailable: unavailable.length, exhausted: executed+failed+deferred+capacityPaused+unavailable.length >= maxJobs }),
  );
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY,
    `## Ciclo di raccolta\n\n- Job completati: ${executed}\n- Errori operativi: ${failed}\n- Job in attesa di evidenze: ${deferred}\n- Job rinviati per spazio su Supabase: ${capacityPaused}\n- Fonti con accesso limitato: ${unavailable.length}\n${unavailable.map(message=>"- "+message).join("\n")}\n${capacityPaused > 0 ? "\n**Mercato in pausa.** I job rinviati saranno riprovati automaticamente quando ci sarà spazio.\n" : ""}`);
  if(failed>0 || (!executed&&!capacityPaused&&unavailable.length>0))process.exitCode=1;
}

async function main(): Promise<void> {
  const { url, key, ref } = remoteConfiguration();
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const jobType = flag("enqueue") as LifecycleJobType | null;
  const wantsDrain = process.argv.includes("--drain");
  const wantsKnownVerifiers = process.argv.includes("--enqueue-known-verifiers");
  if (!jobType && !wantsDrain && !wantsKnownVerifiers) {
    throw new Error("Specificare --enqueue=<JOB_TYPE>, --enqueue-known-verifiers e/o --drain.");
  }

  console.error(`[remote-worker] project=${ref}`);
  if (wantsKnownVerifiers) console.info(JSON.stringify({ action: "enqueue-known-verifiers",
    ...await enqueueDueKnownMarketVerifiers(db) }));
  if (jobType) await enqueue(db, jobType);
  if (wantsDrain) await drain(db);
}

main().finally(async () => { await closeSoldTextWorker(); await closeSourceBrowser(); }).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
