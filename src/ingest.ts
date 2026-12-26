import path from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { from as copyFrom } from "pg-copy-streams";
import { SaxesParser } from "saxes";
import { createClient, createPool } from "./db.js";
import { dispatchEventWebhooks } from "./lib/webhooks.js";
import {
  normalizeDeltaRecord,
  normalizeParcRecord,
  type NormalizedVehicleBase,
  type RawXmlRecord,
} from "./normalize.js";

export type DatasetType = "parc" | "delta";

export interface DataPublicResource {
  title: string;
  format: string | null;
  filesize: number | null;
  last_modified: string;
  url: string;
}

interface DataPublicDataset {
  slug: string;
  resources: DataPublicResource[];
}

export interface IngestOptions {
  dataset: DatasetType;
  limit?: number | null;
  force?: boolean;
  dispatchWebhooks?: boolean;
}

export interface IngestResult {
  skipped: boolean;
  runId: number | null;
  dataset: DatasetType;
  periodMonth: string;
  resource: DataPublicResource;
  rowCount: number;
  durationMs: number;
  peakRssMb: number;
}

const DATASET_API: Record<DatasetType, string> = {
  parc: "https://data.public.lu/api/1/datasets/parc-automobile-du-luxembourg/",
  delta: "https://data.public.lu/api/1/datasets/operations-delta-des-vehicules-au-luxembourg/",
};

const BASE_COLUMNS: ReadonlyArray<keyof NormalizedVehicleBase> = [
  "category_national_code",
  "bodywork_code",
  "bodywork_raw",
  "bodywork_normalized",
  "category_eu_raw",
  "category_eu",
  "color_raw",
  "color_normalized",
  "use_indication_code",
  "origin_country_raw",
  "origin_country",
  "brand_code",
  "brand_raw",
  "brand_normalized",
  "factory_type",
  "model_raw",
  "model_normalized",
  "pvr_number",
  "pvr_variant",
  "pvr_version",
  "first_registration_date",
  "first_registration_lu_date",
  "owner_registration_date",
  "off_road_date",
  "mass_running_order_kg",
  "mass_max_laden_kg",
  "mass_combination_max_kg",
  "mass_coupling_max_kg",
  "mass_towable_unbraked_kg",
  "mass_towable_braked_kg",
  "seats_standing",
  "seats_sitting",
  "length_mm",
  "width_mm",
  "height_mm",
  "axles_simple",
  "axles_tandem",
  "axles_tridem",
  "wheelbase_max_mm",
  "track_axle1_mm",
  "track_axle2_mm",
  "engine_type",
  "fuel_code",
  "fuel_label",
  "fuel_group",
  "cylinders",
  "power_kw",
  "engine_capacity_cc",
  "keeper_type_code",
  "co2_nedc_g_km",
  "fuel_consumption_l_100km",
  "particulates_g_km",
  "nox_g_km",
  "euro_norm",
  "wltp_mass_kg",
  "co2_wltp_g_km",
  "wltp_electric_metric",
  "electric_consumption_wh_km",
  "electric_range_km",
  "electric_net_power_kw",
];

const PARC_COPY_COLUMNS = [
  "ingestion_run_id",
  "snapshot_month",
  ...BASE_COLUMNS,
  "is_leasing_operational",
];

const DELTA_COPY_COLUMNS = [
  "ingestion_run_id",
  "operation_month",
  "operation_code",
  ...BASE_COLUMNS,
];

function parseArgs(argv: string[]): IngestOptions {
  let dataset: DatasetType | null = null;
  let limit: number | null = null;
  let force = false;
  let noWebhooks = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dataset" && argv[i + 1]) {
      const val = argv[++i];
      if (val !== "parc" && val !== "delta") {
        throw new Error(`Invalid --dataset value "${val}". Expected "parc" or "delta".`);
      }
      dataset = val;
    } else if (arg === "--limit" && argv[i + 1]) {
      const val = Number(argv[++i]);
      if (!Number.isInteger(val) || val <= 0) {
        throw new Error(`Invalid --limit value "${argv[i]}". Expected a positive integer.`);
      }
      limit = val;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--no-webhooks") {
      noWebhooks = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!dataset) {
    throw new Error("Missing required flag: --dataset parc|delta");
  }

  return { dataset, limit, force, dispatchWebhooks: !noWebhooks };
}

function toMb(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

export function extractPeriodMonth(filename: string): string {
  const match = filename.match(/(20\d{2})(0[1-9]|1[0-2])/);
  if (!match) {
    throw new Error(`Cannot extract YYYYMM period month from filename "${filename}"`);
  }
  return `${match[1]}-${match[2]}`;
}

function escapeCopyValue(val: string | number | boolean | null): string {
  if (val === null) return "\\N";
  if (typeof val === "boolean") return val ? "t" : "f";
  if (typeof val === "number") return String(val);
  return val
    .replace(/\0/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/\t/g, "\\t")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");
}

export async function resolveLatestXml(dataset: DatasetType): Promise<DataPublicResource> {
  const apiUrl = DATASET_API[dataset];
  const res = await fetch(apiUrl);
  if (!res.ok) {
    throw new Error(`Failed to query ${apiUrl}: HTTP ${res.status}`);
  }
  const data = (await res.json()) as DataPublicDataset;
  const sorted = [...data.resources].sort(
    (a, b) => Date.parse(b.last_modified) - Date.parse(a.last_modified),
  );
  const xml = sorted.find(
    (r) => r.format?.toLowerCase() === "xml" || r.title.toLowerCase().endsWith(".xml"),
  );
  if (!xml) {
    throw new Error(`No XML resource found for dataset "${dataset}"`);
  }
  return xml;
}

export async function runIngest(options: IngestOptions): Promise<IngestResult> {
  const limit = options.limit ?? null;
  const force = options.force ?? false;
  const dispatchWebhooks = options.dispatchWebhooks ?? true;

  const resource = await resolveLatestXml(options.dataset);
  const periodMonth = extractPeriodMonth(resource.title);
  const targetTable = options.dataset === "parc" ? "parc_vehicles" : "delta_operations";
  const monthColumn = options.dataset === "parc" ? "snapshot_month" : "operation_month";
  const copyColumns = options.dataset === "parc" ? PARC_COPY_COLUMNS : DELTA_COPY_COLUMNS;

  console.log(
    `[ingest] dataset=${options.dataset} file=${resource.title} period=${periodMonth} size=${toMb(resource.filesize ?? 0)} MB last_modified=${resource.last_modified} limit=${limit ?? "FULL"} force=${force} webhooks=${dispatchWebhooks}`,
  );

  const controlClient = createClient();
  await controlClient.connect();

  let runId: string | null = null;
  const dataClient = createClient();
  let dataConnected = false;

  try {
    // Idempotency check (applies only to full runs without --force)
    if (!force && limit === null) {
      const existing = await controlClient.query<{
        id: string;
        row_count: number;
        completed_at: string;
      }>(
        `SELECT id, row_count, completed_at
         FROM ingestion_runs
         WHERE dataset_type = $1
           AND period_month = $2
           AND source_last_modified = $3
           AND status = 'completed'
           AND row_limit IS NULL
         ORDER BY completed_at DESC
         LIMIT 1`,
        [options.dataset, periodMonth, resource.last_modified],
      );
      if (existing.rows.length > 0) {
        const prev = existing.rows[0];
        console.log(
          `[skip] Already ingested ${options.dataset} ${periodMonth} (run #${prev.id}, ${prev.row_count} rows, completed ${prev.completed_at}). Pass --force to re-ingest.`,
        );
        return {
          skipped: true,
          runId: Number(prev.id),
          dataset: options.dataset,
          periodMonth,
          resource,
          rowCount: Number(prev.row_count),
          durationMs: 0,
          peakRssMb: 0,
        };
      }
    }

    // Record running audit row on control connection so failures persist after rollback
    const insertRun = await controlClient.query<{ id: string }>(
      `INSERT INTO ingestion_runs
         (dataset_type, period_month, resource_url, resource_filename, source_last_modified, status, row_limit)
       VALUES ($1, $2, $3, $4, $5, 'running', $6)
       RETURNING id`,
      [
        options.dataset,
        periodMonth,
        resource.url,
        resource.title,
        resource.last_modified,
        limit,
      ],
    );
    runId = insertRun.rows[0].id;
    console.log(`[run #${runId}] Starting transactional bulk load into ${targetTable}...`);

    await dataClient.connect();
    dataConnected = true;

    const startTime = performance.now();
    const startMem = process.memoryUsage();
    let peakRss = startMem.rss;
    let peakHeap = startMem.heapUsed;
    let recordCount = 0;
    let bytesDownloaded = 0;
    let stopped = false;

    const updateMem = (): void => {
      const m = process.memoryUsage();
      if (m.rss > peakRss) peakRss = m.rss;
      if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
    };

    await dataClient.query("BEGIN");
    const delRes = await dataClient.query(
      `DELETE FROM ${targetTable} WHERE ${monthColumn} = $1`,
      [periodMonth],
    );
    if ((delRes.rowCount ?? 0) > 0) {
      console.log(
        `[run #${runId}] Cleared ${delRes.rowCount} existing rows for ${monthColumn}='${periodMonth}'.`,
      );
    }

    const copySql = `COPY ${targetTable} (${copyColumns.join(", ")}) FROM STDIN WITH (FORMAT text, NULL '\\N', DELIMITER E'\\t')`;
    const copyStream = dataClient.query(copyFrom(copySql));

    let copyError: Error | null = null;
    copyStream.on("error", (err) => {
      copyError = err;
    });

    const parser = new SaxesParser({ xmlns: false });
    const decoder = new TextDecoder("utf-8");
    const abortController = new AbortController();

    let rootTag: string | null = null;
    let recordTag: string | null = null;
    let currentRecord: RawXmlRecord | null = null;
    let currentField: string | null = null;
    let pendingLines: string[] = [];

    const serializeRecord = (raw: RawXmlRecord): string => {
      if (options.dataset === "parc") {
        const rec = normalizeParcRecord(raw);
        const values: Array<string | number | boolean | null> = [
          runId!,
          periodMonth,
          ...BASE_COLUMNS.map((c) => rec[c]),
          rec.is_leasing_operational,
        ];
        return values.map(escapeCopyValue).join("\t");
      }
      const rec = normalizeDeltaRecord(raw);
      const values: Array<string | number | boolean | null> = [
        runId!,
        periodMonth,
        rec.operation_code,
        ...BASE_COLUMNS.map((c) => rec[c]),
      ];
      return values.map(escapeCopyValue).join("\t");
    };

    parser.on("opentag", (tag) => {
      if (stopped) return;
      if (rootTag === null) {
        rootTag = tag.name;
        return;
      }
      if (currentRecord === null) {
        recordTag = tag.name;
        currentRecord = {};
        return;
      }
      currentField = tag.name;
      currentRecord[tag.name] = "";
    });

    parser.on("text", (text) => {
      if (stopped || currentRecord === null || currentField === null) return;
      currentRecord[currentField] += text;
    });

    parser.on("closetag", (tag) => {
      if (stopped) return;
      if (currentRecord !== null && tag.name === currentField) {
        currentField = null;
        return;
      }
      if (currentRecord !== null && tag.name === recordTag) {
        pendingLines.push(serializeRecord(currentRecord));
        currentRecord = null;
        currentField = null;
        recordCount++;

        if (recordCount % 1000 === 0) {
          updateMem();
        }
        if (recordCount % 50000 === 0) {
          const secs = (performance.now() - startTime) / 1000;
          console.log(
            `[run #${runId}] ${recordCount.toLocaleString()} rows (${Math.round(recordCount / secs).toLocaleString()} rows/s, ${toMb(bytesDownloaded)} MB read, RSS ${toMb(process.memoryUsage().rss)} MB)`,
          );
        }
        if (limit !== null && recordCount >= limit) {
          stopped = true;
          abortController.abort();
        }
      }
    });

    parser.on("error", (err) => {
      if (!stopped) {
        throw new Error(`XML parse error at record ${recordCount}: ${err.message}`);
      }
    });

    const flushPending = async (): Promise<void> => {
      if (copyError) throw copyError;
      if (pendingLines.length === 0) return;
      const chunk = pendingLines.join("\n") + "\n";
      pendingLines = [];
      if (!copyStream.write(chunk)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            cleanup();
            resolve();
          };
          const onError = (err: Error) => {
            cleanup();
            reject(err);
          };
          const cleanup = () => {
            copyStream.off("drain", onDrain);
            copyStream.off("error", onError);
          };
          copyStream.once("drain", onDrain);
          copyStream.once("error", onError);
        });
      }
    };

    const res = await fetch(resource.url, { signal: abortController.signal });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to stream ${resource.url}: HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytesDownloaded += value.byteLength;
        parser.write(decoder.decode(value, { stream: true }));
        await flushPending();
        if (stopped) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    } catch (err) {
      const isAbort =
        stopped &&
        (abortController.signal.aborted ||
          (err instanceof Error && err.name === "AbortError") ||
          (err instanceof Error && err.cause instanceof Error && err.cause.name === "AbortError"));
      if (!isAbort) {
        copyStream.destroy();
        throw err;
      }
    } finally {
      reader.releaseLock();
    }

    if (!stopped) {
      const tail = decoder.decode();
      if (tail) parser.write(tail);
      parser.close();
    }
    await flushPending();

    copyStream.end();
    await finished(copyStream);
    if (copyError) throw copyError;

    updateMem();
    const durationMs = Math.round(performance.now() - startTime);
    const peakRssMb = toMb(peakRss);
    const peakHeapMb = toMb(peakHeap);
    const rowsPerSec = Math.round(recordCount / Math.max(0.001, durationMs / 1000));

    await dataClient.query(
      `UPDATE ingestion_runs
       SET status = 'completed',
           row_count = $2,
           duration_ms = $3,
           peak_rss_mb = $4,
           completed_at = NOW()
       WHERE id = $1`,
      [runId, recordCount, durationMs, peakRssMb],
    );
    await dataClient.query("COMMIT");

    console.log(
      `[done] run #${runId} | ${targetTable} | rows=${recordCount.toLocaleString()} | time=${(durationMs / 1000).toFixed(2)}s | rate=${rowsPerSec.toLocaleString()} rows/s | downloaded=${toMb(bytesDownloaded)} MB | peak_rss=${peakRssMb} MB | peak_heap=${peakHeapMb} MB`,
    );

    console.log(`[analyze] Running ANALYZE ${targetTable}...`);
    await dataClient.query(`ANALYZE ${targetTable}`);
    console.log(`[analyze] Complete.`);

    const mvNames =
      options.dataset === "parc"
        ? ["mv_parc_summary", "mv_parc_models"]
        : ["mv_delta_summary", "mv_delta_models"];
    for (const mvName of mvNames) {
      console.log(`[refresh] Refreshing materialized view ${mvName} concurrently...`);
      const refreshStart = performance.now();
      await dataClient.query(`REFRESH MATERIALIZED VIEW CONCURRENTLY ${mvName}`);
      await dataClient.query(`ANALYZE ${mvName}`);
      console.log(
        `[refresh] ${mvName} refreshed in ${((performance.now() - refreshStart) / 1000).toFixed(2)}s.`,
      );
    }

    if (dispatchWebhooks && limit === null) {
      const eventType = options.dataset === "parc" ? "parc.ingested" : "delta.ingested";
      const pool = createPool();
      try {
        console.log(`[webhooks] Dispatching '${eventType}' for ${periodMonth}...`);
        const summary = await dispatchEventWebhooks(pool, eventType, periodMonth, Number(runId));
        console.log(
          `[webhooks] matched=${summary.matched_subscriptions} delivered=${summary.delivered} failed=${summary.failed}`,
        );
      } finally {
        await pool.end();
      }
    }

    return {
      skipped: false,
      runId: Number(runId),
      dataset: options.dataset,
      periodMonth,
      resource,
      rowCount: recordCount,
      durationMs,
      peakRssMb,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[error] Ingestion failed: ${message}`);

    if (dataConnected) {
      try {
        await dataClient.query("ROLLBACK");
      } catch {
        // Ignore rollback failure if connection broke during COPY
      }
    }

    if (runId !== null) {
      try {
        await controlClient.query(
          `UPDATE ingestion_runs
           SET status = 'failed',
               error_message = $2,
               completed_at = NOW()
           WHERE id = $1`,
          [runId, message.slice(0, 2000)],
        );
      } catch (updateErr) {
        console.error("[error] Failed to record failure status:", updateErr);
      }
    }

    throw err;
  } finally {
    if (dataConnected) {
      await dataClient.end().catch(() => {});
    }
    await controlClient.end().catch(() => {});
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runIngest(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
  });
}
