import { createPool } from "./db.js";
import {
  extractPeriodMonth,
  resolveLatestXml,
  runIngest,
  type DatasetType,
} from "./ingest.js";

interface WatchOptions {
  dryRun: boolean;
  dataset: DatasetType | "all";
  dispatchWebhooks: boolean;
}

function parseArgs(argv: string[]): WatchOptions {
  let dryRun = false;
  let dataset: DatasetType | "all" = "all";
  let noWebhooks = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--no-webhooks") {
      noWebhooks = true;
    } else if (arg === "--dataset" && argv[i + 1]) {
      const val = argv[++i];
      if (val !== "parc" && val !== "delta" && val !== "all") {
        throw new Error(`Invalid --dataset value "${val}". Expected "parc", "delta", or "all".`);
      }
      dataset = val;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { dryRun, dataset, dispatchWebhooks: !noWebhooks };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const targets: DatasetType[] = opts.dataset === "all" ? ["parc", "delta"] : [opts.dataset];

  console.log(
    `[watcher] Checking data.public.lu for updates (datasets=${targets.join(",")}, dryRun=${opts.dryRun}, webhooks=${opts.dispatchWebhooks})`,
  );

  const pool = createPool();
  const updates: DatasetType[] = [];

  try {
    for (const dataset of targets) {
      const remote = await resolveLatestXml(dataset);
      const remotePeriod = extractPeriodMonth(remote.title);
      const remoteModifiedMs = Date.parse(remote.last_modified);

      const { rows } = await pool.query<{
        id: string;
        period_month: string;
        source_last_modified: Date | null;
        row_count: number;
      }>(
        `SELECT id, period_month, source_last_modified, row_count
         FROM ingestion_runs
         WHERE dataset_type = $1
           AND status = 'completed'
           AND row_limit IS NULL
         ORDER BY period_month DESC, completed_at DESC
         LIMIT 1`,
        [dataset],
      );

      const local = rows[0];
      const localPeriod = local ? local.period_month.trim() : null;
      const localModifiedMs = local?.source_last_modified
        ? local.source_last_modified.getTime()
        : null;

      const isUpToDate =
        local !== undefined &&
        localPeriod === remotePeriod &&
        localModifiedMs !== null &&
        Math.abs(localModifiedMs - remoteModifiedMs) < 1000;

      if (isUpToDate) {
        console.log(
          `[up-to-date] ${dataset} (${remotePeriod}) | file=${remote.title} | last_modified=${remote.last_modified} | local_run=#${local.id} (${Number(local.row_count).toLocaleString()} rows)`,
        );
      } else {
        console.log(
          `[update-available] ${dataset} | remote=${remotePeriod} (${remote.title}, ${remote.last_modified}) | local=${localPeriod ?? "none"} (${local?.source_last_modified?.toISOString() ?? "none"})`,
        );
        updates.push(dataset);
      }
    }
  } finally {
    await pool.end();
  }

  if (updates.length === 0) {
    console.log("[watcher] All checked datasets are already up to date.");
    return;
  }

  if (opts.dryRun) {
    console.log(`[watcher] Dry run complete. Would ingest: ${updates.join(", ")}.`);
    return;
  }

  for (const dataset of updates) {
    console.log(`[watcher] Starting automated ingest for ${dataset}...`);
    await runIngest({
      dataset,
      force: true,
      dispatchWebhooks: opts.dispatchWebhooks,
    });
  }

  console.log("[watcher] Automated watch cycle complete.");
}

main().catch((err) => {
  console.error("[watcher] Fatal error:", err);
  process.exit(1);
});
