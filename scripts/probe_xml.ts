import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { SaxesParser } from "saxes";

const MAX_RECORDS = 5000;
const TODAY_YYYYMMDD = "20261226";

const DATASETS = {
  parc: {
    label: "Parc Automobile",
    apiUrl: "https://data.public.lu/api/1/datasets/parc-automobile-du-luxembourg/",
    sampleOut: path.join("docs", "samples", "parc_automobile_samples.json"),
  },
  delta: {
    label: "Opérations Delta",
    apiUrl: "https://data.public.lu/api/1/datasets/operations-delta-des-vehicules-au-luxembourg/",
    sampleOut: path.join("docs", "samples", "operations_delta_samples.json"),
  },
} as const;

interface DataPublicResource {
  title: string;
  format: string | null;
  filesize: number | null;
  last_modified: string;
  url: string;
}

interface DataPublicDataset {
  slug: string;
  title: string;
  resources: DataPublicResource[];
}

interface SelectedFiles {
  latestXml: DataPublicResource;
  latestPdf: DataPublicResource | null;
}

type RawRecord = Record<string, string>;

interface DateFieldStats {
  nonEmpty: number;
  invalidFormat: string[];
  invalidCalendar: string[];
  outOfRangeYear: string[];
  futureDate: string[];
  sentinelCounts: Record<string, number>;
  minDate: string | null;
  maxDate: string | null;
}

interface NumericFieldStats {
  nonEmpty: number;
  zeroCount: number;
  zeroFloatCount: number;
  commaDecimalExamples: string[];
  nonNumericExamples: string[];
  negativeExamples: string[];
  min: number | null;
  max: number | null;
}

interface FieldStats {
  presentCount: number;
  nonEmptyCount: number;
  leadingTrailingWsCount: number;
  nonAsciiCount: number;
  replacementCharCount: number;
  controlCharCount: number;
  doubleSpaceCount: number;
  mojibakeSuspectCount: number;
}

interface StreamReport {
  label: string;
  resource: DataPublicResource;
  xmlDeclaration: string;
  rootTag: string | null;
  recordTag: string | null;
  benchmark: {
    recordsParsed: number;
    bytesDownloaded: number;
    mbDownloaded: number;
    elapsedMs: number;
    parseOnlyMs: number;
    recordsPerSec: number;
    parseOnlyRecordsPerSec: number;
    startRssMb: number;
    peakRssMb: number;
    endRssMb: number;
    peakHeapUsedMb: number;
    endHeapUsedMb: number;
  };
  fieldOrder: string[];
  fieldStats: Record<string, FieldStats>;
  orderingBias: {
    firstRecordSummary: Record<string, string>;
    lastRecordSummary: Record<string, string>;
  };
  libmrq: {
    emptyCount: number;
    placeholderCounts: Record<string, number>;
    leadingTrailingWsExamples: string[];
    nonAsciiExamples: string[];
    normalizedVariantGroups: Array<{ normalized: string; variants: Record<string, number> }>;
    codmrqToMultipleLibmrq: Array<{ codmrq: string; libmrqs: Record<string, number> }>;
    libmrqToMultipleCodmrq: Array<{ libmrq: string; codmrqs: Record<string, number> }>;
    topValues: Array<[string, number]>;
  };
  typcom: {
    emptyCount: number;
    placeholderCounts: Record<string, number>;
    leadingTrailingWsExamples: string[];
    nonAsciiExamples: string[];
    mixedCaseExamples: string[];
    weirdCharExamples: string[];
    longestExamples: string[];
    topValues: Array<[string, number]>;
  };
  dates: Record<string, DateFieldStats>;
  dateAnomalies: {
    datcirBeforeDatcirprm: Array<{ sample: string; datcirprm: string; datcir: string }>;
    datcirGdBeforeDatcirprm: Array<{ sample: string; datcirprm: string; datcirGd: string }>;
    datcirGdAfterDatcir: Array<{ sample: string; datcirGd: string; datcir: string }>;
    dathorcirBeforeDatcir: Array<{ sample: string; datcir: string; dathorcir: string }>;
    dathorcirBeforeDatcirprm: Array<{ sample: string; datcirprm: string; dathorcir: string }>;
    counts: {
      datcirBeforeDatcirprm: number;
      datcirGdBeforeDatcirprm: number;
      datcirGdAfterDatcir: number;
      dathorcirBeforeDatcir: number;
      dathorcirBeforeDatcirprm: number;
    };
  };
  numerics: Record<string, NumericFieldStats>;
  numericAnomalies: {
    mvidGreaterThanMmaCount: number;
    mvidGreaterThanMmaExamples: string[];
    pkwZeroOnMotorizedCount: number;
    pkwZeroOnMotorizedExamples: string[];
    nonIntegerWeightExamples: string[];
  };
  casingAndEncoding: {
    libcarCasingCounts: { allUpper: number; mixedOrTitle: number; allLower: number; other: number };
    libcarAllUpperExamples: string[];
    libcarMixedExamples: string[];
    libcarDuplicateInsensitiveGroups: Array<{ normalized: string; variants: Record<string, number> }>;
    coulTopValues: Array<[string, number]>;
    eunormTopValues: Array<[string, number]>;
    mojibakeExamples: string[];
    controlCharExamples: string[];
    doubleSpaceExamples: string[];
    replacementCharExamples: string[];
    nonAsciiFieldCounts: Record<string, number>;
  };
  distributions: {
    codeop: Array<[string, number]>;
    catstc: Array<[string, number]>;
    cateu: Array<[string, number]>;
    codcrbLibcrb: Array<[string, number]>;
    codcrbToMultipleLibcrb: Array<{ codcrb: string; libcrbs: Record<string, number> }>;
    libcrbToMultipleCodcrb: Array<{ libcrb: string; codcrbs: Record<string, number> }>;
    induti: Array<[string, number]>;
    infouti: Array<[string, number]>;
    lo: Array<[string, number]>;
    i4x4: Array<[string, number]>;
    abs: Array<[string, number]>;
    asr: Array<[string, number]>;
    paypvn: Array<[string, number]>;
  };
  potentialPiiTags: string[];
  sampleReasons: string[];
}

function toMb(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

function incrementMap(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function topEntries(map: Map<string, number>, limit = 15): Array<[string, number]> {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

function mapToRecord(map: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of [...map.entries()].sort((a, b) => b[1] - a[1])) {
    out[k] = v;
  }
  return out;
}

function pushUnique(arr: string[], val: string, max = 10): void {
  if (arr.length < max && !arr.includes(val)) {
    arr.push(val);
  }
}

function normalizeBrand(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function isPlaceholder(val: string): boolean {
  const t = val.trim().toUpperCase();
  return (
    t === "-" ||
    t === "--" ||
    t === "0" ||
    t === "." ||
    t === "/" ||
    t === "N/A" ||
    t === "NA" ||
    t === "NULL" ||
    t === "NONE" ||
    t === "INCONNU" ||
    t === "UNKNOWN" ||
    t === "NON-SPECIFIE" ||
    t === "NON SPECIFIE" ||
    t === "SANS" ||
    t === "?" ||
    t === "*"
  );
}

function isValidCalendarDate(yyyymmdd: string): boolean {
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function sanitizeRecord(rec: RawRecord): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(rec)) {
    const trimmed = v.trim();
    out[k] = trimmed.length === 0 ? null : trimmed;
  }
  return out;
}

async function resolveLatestFiles(apiUrl: string): Promise<SelectedFiles> {
  const res = await fetch(apiUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch dataset metadata from ${apiUrl}: HTTP ${res.status}`);
  }
  const data = (await res.json()) as DataPublicDataset;
  const sorted = [...data.resources].sort(
    (a, b) => Date.parse(b.last_modified) - Date.parse(a.last_modified),
  );

  const latestXml = sorted.find(
    (r) => r.format?.toLowerCase() === "xml" || r.title.toLowerCase().endsWith(".xml"),
  );
  if (!latestXml) {
    throw new Error(`No XML resource found in dataset ${data.slug}`);
  }

  const latestPdf =
    sorted.find(
      (r) => r.format?.toLowerCase() === "pdf" || r.title.toLowerCase().endsWith(".pdf"),
    ) ?? null;

  return { latestXml, latestPdf };
}

async function probeStream(
  kind: "parc" | "delta",
  label: string,
  resource: DataPublicResource,
  sampleOutPath: string,
): Promise<StreamReport> {
  const abortController = new AbortController();
  const parser = new SaxesParser({ xmlns: false });
  const decoder = new TextDecoder("utf-8");

  const startMem = process.memoryUsage();
  let peakRss = startMem.rss;
  let peakHeapUsed = startMem.heapUsed;

  const updatePeakMem = (): void => {
    const m = process.memoryUsage();
    if (m.rss > peakRss) peakRss = m.rss;
    if (m.heapUsed > peakHeapUsed) peakHeapUsed = m.heapUsed;
  };

  let xmlDeclaration = "";
  let rootTag: string | null = null;
  let recordTag: string | null = null;
  let currentRecord: RawRecord | null = null;
  let currentField: string | null = null;
  let recordCount = 0;
  let stopped = false;
  let bytesDownloaded = 0;
  let firstChunkTime = 0;
  let finishTime = 0;

  // Analytics state
  const fieldOrder: string[] = [];
  const fieldSet = new Set<string>();
  const fieldStatsMap = new Map<string, FieldStats>();

  const ensureField = (name: string): FieldStats => {
    let st = fieldStatsMap.get(name);
    if (!st) {
      st = {
        presentCount: 0,
        nonEmptyCount: 0,
        leadingTrailingWsCount: 0,
        nonAsciiCount: 0,
        replacementCharCount: 0,
        controlCharCount: 0,
        doubleSpaceCount: 0,
        mojibakeSuspectCount: 0,
      };
      fieldStatsMap.set(name, st);
    }
    return st;
  };

  let firstRecordSummary: Record<string, string> = {};
  let lastRecordSummary: Record<string, string> = {};

  // LIBMRQ
  let libmrqEmpty = 0;
  const libmrqPlaceholders = new Map<string, number>();
  const libmrqWsExamples: string[] = [];
  const libmrqNonAsciiExamples: string[] = [];
  const libmrqCounts = new Map<string, number>();
  const libmrqByNorm = new Map<string, Map<string, number>>();
  const codmrqToLibmrq = new Map<string, Map<string, number>>();
  const libmrqToCodmrq = new Map<string, Map<string, number>>();

  // TYPCOM
  let typcomEmpty = 0;
  const typcomPlaceholders = new Map<string, number>();
  const typcomWsExamples: string[] = [];
  const typcomNonAsciiExamples: string[] = [];
  const typcomMixedCaseExamples: string[] = [];
  const typcomWeirdCharExamples: string[] = [];
  const typcomLongestSet = new Set<string>();
  const typcomCounts = new Map<string, number>();

  // Dates
  const dateFields = ["DATCIRPRM", "DATCIR_GD", "DATCIR", "DATHORCIR"];
  const dateStats: Record<string, DateFieldStats> = {};
  for (const df of dateFields) {
    dateStats[df] = {
      nonEmpty: 0,
      invalidFormat: [],
      invalidCalendar: [],
      outOfRangeYear: [],
      futureDate: [],
      sentinelCounts: {},
      minDate: null,
      maxDate: null,
    };
  }
  const dateAnomalies = {
    datcirBeforeDatcirprm: [] as Array<{ sample: string; datcirprm: string; datcir: string }>,
    datcirGdBeforeDatcirprm: [] as Array<{ sample: string; datcirprm: string; datcirGd: string }>,
    datcirGdAfterDatcir: [] as Array<{ sample: string; datcirGd: string; datcir: string }>,
    dathorcirBeforeDatcir: [] as Array<{ sample: string; datcir: string; dathorcir: string }>,
    dathorcirBeforeDatcirprm: [] as Array<{ sample: string; datcirprm: string; dathorcir: string }>,
    counts: {
      datcirBeforeDatcirprm: 0,
      datcirGdBeforeDatcirprm: 0,
      datcirGdAfterDatcir: 0,
      dathorcirBeforeDatcir: 0,
      dathorcirBeforeDatcirprm: 0,
    },
  };

  // Numerics
  const numericFields = [
    "PKW",
    "CYD",
    "INFCO2",
    "CO2WLTP",
    "L100KM",
    "MVID",
    "MMA",
    "MMAENS",
    "MMAATT",
    "MMARSF",
    "MMARAF",
    "CONSELEC",
    "AUTOELEC",
    "PKWELECNET",
    "NBRCYL",
    "PLAASS",
    "LON",
    "LAR",
    "HAU",
  ];
  const numericStats: Record<string, NumericFieldStats> = {};
  for (const nf of numericFields) {
    numericStats[nf] = {
      nonEmpty: 0,
      zeroCount: 0,
      zeroFloatCount: 0,
      commaDecimalExamples: [],
      nonNumericExamples: [],
      negativeExamples: [],
      min: null,
      max: null,
    };
  }
  let mvidGreaterThanMmaCount = 0;
  const mvidGreaterThanMmaExamples: string[] = [];
  let pkwZeroOnMotorizedCount = 0;
  const pkwZeroOnMotorizedExamples: string[] = [];
  const nonIntegerWeightExamples: string[] = [];

  // Casing & encoding
  const libcarCasingCounts = { allUpper: 0, mixedOrTitle: 0, allLower: 0, other: 0 };
  const libcarAllUpperExamples: string[] = [];
  const libcarMixedExamples: string[] = [];
  const libcarByNorm = new Map<string, Map<string, number>>();
  const coulCounts = new Map<string, number>();
  const eunormCounts = new Map<string, number>();
  const mojibakeExamples: string[] = [];
  const controlCharExamples: string[] = [];
  const doubleSpaceExamples: string[] = [];
  const replacementCharExamples: string[] = [];

  // Distributions
  const distCodeop = new Map<string, number>();
  const distCatstc = new Map<string, number>();
  const distCateu = new Map<string, number>();
  const distCodcrbLibcrb = new Map<string, number>();
  const codcrbToLibcrb = new Map<string, Map<string, number>>();
  const libcrbToCodcrb = new Map<string, Map<string, number>>();
  const distInduti = new Map<string, number>();
  const distInfouti = new Map<string, number>();
  const distLo = new Map<string, number>();
  const distI4x4 = new Map<string, number>();
  const distAbs = new Map<string, number>();
  const distAsr = new Map<string, number>();
  const distPaypvn = new Map<string, number>();

  // Sample selection slots (3 diverse records)
  const sampleRecords: Array<{ idx: number; rec: RawRecord }> = [];
  const sampleReasons: string[] = [];
  let firstEarlyRecord: { idx: number; rec: RawRecord } | null = null;
  let passengerIceRecord: { idx: number; rec: RawRecord } | null = null;
  let modernWltpOrEvRecord: { idx: number; rec: RawRecord } | null = null;
  const seenDeltaCodeops = new Map<string, { idx: number; rec: RawRecord }>();
  const deltaDistinctSamples: Array<{ idx: number; rec: RawRecord }> = [];

  const analyzeRecord = (rec: RawRecord): void => {
    const recSummary: Record<string, string> = {
      CODEOP: rec.CODEOP ?? "",
      CATSTC: rec.CATSTC ?? "",
      CATEU: rec.CATEU ?? "",
      LIBMRQ: rec.LIBMRQ ?? "",
      TYPCOM: rec.TYPCOM ?? "",
      DATCIRPRM: rec.DATCIRPRM ?? "",
      DATHORCIR: rec.DATHORCIR ?? "",
    };
    if (recordCount === 1) firstRecordSummary = recSummary;
    if (recordCount === MAX_RECORDS) lastRecordSummary = recSummary;

    const labelId = `${rec.LIBMRQ || "?"} ${rec.TYPCOM || ""} (${rec.CATEU || rec.CATSTC || "?"})`;

    for (const [k, raw] of Object.entries(rec)) {
      const st = ensureField(k);
      st.presentCount++;
      if (raw.length > 0) {
        st.nonEmptyCount++;
        if (raw !== raw.trim()) st.leadingTrailingWsCount++;
        if (/[^\x00-\x7F]/.test(raw)) st.nonAsciiCount++;
        if (raw.includes("\uFFFD")) {
          st.replacementCharCount++;
          pushUnique(replacementCharExamples, `${k}=${JSON.stringify(raw)}`);
        }
        // eslint-disable-next-line no-control-regex
        if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(raw)) {
          st.controlCharCount++;
          pushUnique(controlCharExamples, `${k}=${JSON.stringify(raw)}`);
        }
        if (/ {2,}/.test(raw)) {
          st.doubleSpaceCount++;
          pushUnique(doubleSpaceExamples, `${k}=${JSON.stringify(raw)}`);
        }
        if (/Ã[\x80-\xBF]|Â[\x80-\xBF]|â€/.test(raw)) {
          st.mojibakeSuspectCount++;
          pushUnique(mojibakeExamples, `${k}=${JSON.stringify(raw)}`);
        }
      }
    }

    // LIBMRQ
    const mrqRaw = rec.LIBMRQ ?? "";
    const mrq = mrqRaw.trim();
    const codmrq = (rec.CODMRQ ?? "").trim();
    if (mrq.length === 0) {
      libmrqEmpty++;
    } else {
      incrementMap(libmrqCounts, mrq);
      if (isPlaceholder(mrq)) incrementMap(libmrqPlaceholders, mrq);
      if (mrqRaw !== mrq) pushUnique(libmrqWsExamples, JSON.stringify(mrqRaw));
      if (/[^\x00-\x7F]/.test(mrq)) pushUnique(libmrqNonAsciiExamples, mrq);
      const norm = normalizeBrand(mrq);
      if (norm.length > 0) {
        let m = libmrqByNorm.get(norm);
        if (!m) {
          m = new Map();
          libmrqByNorm.set(norm, m);
        }
        incrementMap(m, mrq);
      }
      if (codmrq.length > 0) {
        let cm = codmrqToLibmrq.get(codmrq);
        if (!cm) {
          cm = new Map();
          codmrqToLibmrq.set(codmrq, cm);
        }
        incrementMap(cm, mrq);

        let lm = libmrqToCodmrq.get(mrq);
        if (!lm) {
          lm = new Map();
          libmrqToCodmrq.set(mrq, lm);
        }
        incrementMap(lm, codmrq);
      }
    }

    // TYPCOM
    const typRaw = rec.TYPCOM ?? "";
    const typ = typRaw.trim();
    if (typ.length === 0) {
      typcomEmpty++;
    } else {
      incrementMap(typcomCounts, typ);
      if (isPlaceholder(typ)) incrementMap(typcomPlaceholders, typ);
      if (typRaw !== typ) pushUnique(typcomWsExamples, JSON.stringify(typRaw));
      if (/[^\x00-\x7F]/.test(typ)) pushUnique(typcomNonAsciiExamples, typ);
      if (/[a-z]/.test(typ) && /[A-Z]/.test(typ)) pushUnique(typcomMixedCaseExamples, typ);
      if (/[^A-Za-z0-9\s\-./+()&]/.test(typ)) pushUnique(typcomWeirdCharExamples, typ);
      if (typ.length >= 25) typcomLongestSet.add(typ);
    }

    // Dates
    const validDates: Record<string, string> = {};
    for (const df of dateFields) {
      const val = (rec[df] ?? "").trim();
      if (val.length === 0) continue;
      const ds = dateStats[df];
      ds.nonEmpty++;
      if (!/^\d{8}$/.test(val)) {
        pushUnique(ds.invalidFormat, val);
        continue;
      }
      if (!isValidCalendarDate(val)) {
        pushUnique(ds.invalidCalendar, val);
        continue;
      }
      const year = Number(val.slice(0, 4));
      if (year < 1900 || year > 2026) {
        pushUnique(ds.outOfRangeYear, val);
      }
      if (val > TODAY_YYYYMMDD) {
        pushUnique(ds.futureDate, val);
      }
      if (
        val === "19000101" ||
        val === "19010101" ||
        val === "19700101" ||
        val === "20000101" ||
        val === "99991231" ||
        val.endsWith("0000")
      ) {
        ds.sentinelCounts[val] = (ds.sentinelCounts[val] ?? 0) + 1;
      }
      if (ds.minDate === null || val < ds.minDate) ds.minDate = val;
      if (ds.maxDate === null || val > ds.maxDate) ds.maxDate = val;
      validDates[df] = val;
    }
    if (validDates.DATCIR && validDates.DATCIRPRM && validDates.DATCIR < validDates.DATCIRPRM) {
      dateAnomalies.counts.datcirBeforeDatcirprm++;
      if (dateAnomalies.datcirBeforeDatcirprm.length < 10) {
        dateAnomalies.datcirBeforeDatcirprm.push({
          sample: labelId,
          datcirprm: validDates.DATCIRPRM,
          datcir: validDates.DATCIR,
        });
      }
    }
    if (
      validDates.DATCIR_GD &&
      validDates.DATCIRPRM &&
      validDates.DATCIR_GD < validDates.DATCIRPRM
    ) {
      dateAnomalies.counts.datcirGdBeforeDatcirprm++;
      if (dateAnomalies.datcirGdBeforeDatcirprm.length < 10) {
        dateAnomalies.datcirGdBeforeDatcirprm.push({
          sample: labelId,
          datcirprm: validDates.DATCIRPRM,
          datcirGd: validDates.DATCIR_GD,
        });
      }
    }
    if (validDates.DATCIR_GD && validDates.DATCIR && validDates.DATCIR_GD > validDates.DATCIR) {
      dateAnomalies.counts.datcirGdAfterDatcir++;
      if (dateAnomalies.datcirGdAfterDatcir.length < 10) {
        dateAnomalies.datcirGdAfterDatcir.push({
          sample: labelId,
          datcirGd: validDates.DATCIR_GD,
          datcir: validDates.DATCIR,
        });
      }
    }
    if (validDates.DATHORCIR && validDates.DATCIR && validDates.DATHORCIR < validDates.DATCIR) {
      dateAnomalies.counts.dathorcirBeforeDatcir++;
      if (dateAnomalies.dathorcirBeforeDatcir.length < 10) {
        dateAnomalies.dathorcirBeforeDatcir.push({
          sample: labelId,
          datcir: validDates.DATCIR,
          dathorcir: validDates.DATHORCIR,
        });
      }
    }
    if (
      validDates.DATHORCIR &&
      validDates.DATCIRPRM &&
      validDates.DATHORCIR < validDates.DATCIRPRM
    ) {
      dateAnomalies.counts.dathorcirBeforeDatcirprm++;
      if (dateAnomalies.dathorcirBeforeDatcirprm.length < 10) {
        dateAnomalies.dathorcirBeforeDatcirprm.push({
          sample: labelId,
          datcirprm: validDates.DATCIRPRM,
          dathorcir: validDates.DATHORCIR,
        });
      }
    }

    // Numerics
    for (const nf of numericFields) {
      const val = (rec[nf] ?? "").trim();
      if (val.length === 0) continue;
      const ns = numericStats[nf];
      ns.nonEmpty++;
      if (val === "0") ns.zeroCount++;
      if (/^0\.0+$/.test(val)) ns.zeroFloatCount++;
      if (val.includes(",")) pushUnique(ns.commaDecimalExamples, val);
      const parsed = Number(val);
      if (!Number.isFinite(parsed)) {
        pushUnique(ns.nonNumericExamples, val);
        continue;
      }
      if (parsed < 0) pushUnique(ns.negativeExamples, val);
      if (ns.min === null || parsed < ns.min) ns.min = parsed;
      if (ns.max === null || parsed > ns.max) ns.max = parsed;
    }

    const mvid = Number((rec.MVID ?? "").trim());
    const mma = Number((rec.MMA ?? "").trim());
    if (
      (rec.MVID ?? "").trim() !== "" &&
      (rec.MMA ?? "").trim() !== "" &&
      Number.isFinite(mvid) &&
      Number.isFinite(mma) &&
      mma > 0 &&
      mvid > mma
    ) {
      mvidGreaterThanMmaCount++;
      pushUnique(mvidGreaterThanMmaExamples, `${labelId}: MVID=${rec.MVID} > MMA=${rec.MMA}`);
    }
    if (/\./.test((rec.MVID ?? "").trim()) || /\./.test((rec.MMA ?? "").trim())) {
      pushUnique(nonIntegerWeightExamples, `${labelId}: MVID=${rec.MVID}, MMA=${rec.MMA}`);
    }

    const cateu = (rec.CATEU ?? "").trim();
    const catstc = (rec.CATSTC ?? "").trim();
    const pkwRaw = (rec.PKW ?? "").trim();
    const isTrailer =
      cateu.startsWith("O") ||
      ["80", "81", "82", "83", "84", "85", "86", "87", "88", "89", "52", "18"].includes(catstc);
    if (!isTrailer && (pkwRaw === "0" || /^0\.0+$/.test(pkwRaw))) {
      pkwZeroOnMotorizedCount++;
      pushUnique(pkwZeroOnMotorizedExamples, `${labelId}: PKW=${pkwRaw}, LIBCRB=${rec.LIBCRB || "<empty>"}`);
    }

    // LIBCAR casing
    const libcar = (rec.LIBCAR ?? "").trim();
    if (libcar.length > 0) {
      const hasUpper = /[A-ZÀ-ÖØ-Þ]/.test(libcar);
      const hasLower = /[a-zà-öø-ÿ]/.test(libcar);
      if (hasUpper && !hasLower) {
        libcarCasingCounts.allUpper++;
        pushUnique(libcarAllUpperExamples, libcar);
      } else if (hasUpper && hasLower) {
        libcarCasingCounts.mixedOrTitle++;
        pushUnique(libcarMixedExamples, libcar);
      } else if (hasLower && !hasUpper) {
        libcarCasingCounts.allLower++;
      } else {
        libcarCasingCounts.other++;
      }
      const normCar = normalizeBrand(libcar);
      if (normCar.length > 0) {
        let m = libcarByNorm.get(normCar);
        if (!m) {
          m = new Map();
          libcarByNorm.set(normCar, m);
        }
        incrementMap(m, libcar);
      }
    }

    incrementMap(coulCounts, (rec.COUL ?? "").trim() || "<empty>");
    incrementMap(eunormCounts, (rec.EUNORM ?? "").trim() || "<empty>");

    // Distributions
    if ("CODEOP" in rec) incrementMap(distCodeop, (rec.CODEOP ?? "").trim() || "<empty>");
    incrementMap(distCatstc, catstc || "<empty>");
    incrementMap(distCateu, cateu || "<empty>");
    const codcrb = (rec.CODCRB ?? "").trim();
    const libcrb = (rec.LIBCRB ?? "").trim();
    incrementMap(distCodcrbLibcrb, `${codcrb || "<empty>"} | ${libcrb || "<empty>"}`);
    if (codcrb.length > 0 || libcrb.length > 0) {
      const cKey = codcrb || "<empty>";
      const lKey = libcrb || "<empty>";
      let cm = codcrbToLibcrb.get(cKey);
      if (!cm) {
        cm = new Map();
        codcrbToLibcrb.set(cKey, cm);
      }
      incrementMap(cm, lKey);

      let lm = libcrbToCodcrb.get(lKey);
      if (!lm) {
        lm = new Map();
        libcrbToCodcrb.set(lKey, lm);
      }
      incrementMap(lm, cKey);
    }
    incrementMap(distInduti, (rec.INDUTI ?? "").trim() || "<empty>");
    incrementMap(distInfouti, (rec.INFOUTI ?? "").trim() || "<empty>");
    if ("LO" in rec) incrementMap(distLo, (rec.LO ?? "").trim() || "<empty>");
    incrementMap(distI4x4, (rec.I4x4 ?? "").trim() || "<empty>");
    incrementMap(distAbs, (rec.ABS ?? "").trim() || "<empty>");
    incrementMap(distAsr, (rec.ASR ?? "").trim() || "<empty>");
    incrementMap(distPaypvn, (rec.PAYPVN ?? "").trim() || "<empty>");

    // Diverse sample capture
    if (kind === "parc") {
      if (!firstEarlyRecord && recordCount <= 5) {
        firstEarlyRecord = { idx: recordCount, rec: { ...rec } };
      }
      if (
        !passengerIceRecord &&
        cateu === "M1" &&
        codcrb !== "" &&
        (rec.INFCO2 ?? "").trim() !== ""
      ) {
        passengerIceRecord = { idx: recordCount, rec: { ...rec } };
      }
      if (
        !modernWltpOrEvRecord &&
        ((rec.CO2WLTP ?? "").trim() !== "" ||
          (rec.CONSELEC ?? "").trim() !== "" ||
          (rec.PKWELECNET ?? "").trim() !== "")
      ) {
        modernWltpOrEvRecord = { idx: recordCount, rec: { ...rec } };
      }
      if (sampleRecords.length < 3) {
        // Fallback buffer (distinct record indices and categories)
        if (recordCount === 1 || recordCount === 2500 || recordCount === 4999) {
          sampleRecords.push({ idx: recordCount, rec: { ...rec } });
        }
      }
    } else {
      const op = (rec.CODEOP ?? "").trim() || "<empty>";
      if (!seenDeltaCodeops.has(op)) {
        seenDeltaCodeops.set(op, { idx: recordCount, rec: { ...rec } });
      }
      if (
        !modernWltpOrEvRecord &&
        ((rec.CO2WLTP ?? "").trim() !== "" ||
          (rec.CONSELEC ?? "").trim() !== "" ||
          (rec.PKWELECNET ?? "").trim() !== "")
      ) {
        modernWltpOrEvRecord = { idx: recordCount, rec: { ...rec } };
      }
      if (
        !passengerIceRecord &&
        cateu === "M1" &&
        (rec.CODCRB ?? "").trim() !== "" &&
        (rec.CO2WLTP ?? "").trim() === "" &&
        (rec.INFCO2 ?? "").trim() !== ""
      ) {
        passengerIceRecord = { idx: recordCount, rec: { ...rec } };
      }
      if (deltaDistinctSamples.length < 3) {
        if (recordCount === 1 || recordCount === 2500 || recordCount === 4999) {
          deltaDistinctSamples.push({ idx: recordCount, rec: { ...rec } });
        }
      }
    }
  };

  parser.on("processinginstruction", (pi) => {
    if (pi.target === "xml") {
      xmlDeclaration = `<?${pi.target} ${pi.body}?>`;
    }
  });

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
    if (!fieldSet.has(tag.name)) {
      fieldSet.add(tag.name);
      fieldOrder.push(tag.name);
    }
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
      recordCount++;
      analyzeRecord(currentRecord);
      currentRecord = null;
      currentField = null;
      if (recordCount % 200 === 0) {
        updatePeakMem();
      }
      if (recordCount >= MAX_RECORDS) {
        stopped = true;
        finishTime = performance.now();
        updatePeakMem();
        abortController.abort();
      }
    }
  });

  parser.on("error", (err) => {
    if (!stopped) {
      throw new Error(`XML parse error in ${label} at record ${recordCount}: ${err.message}`);
    }
  });

  const startTime = performance.now();
  const res = await fetch(resource.url, { signal: abortController.signal });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to stream ${resource.url}: HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (firstChunkTime === 0) firstChunkTime = performance.now();
      bytesDownloaded += value.byteLength;
      const chunk = decoder.decode(value, { stream: true });
      parser.write(chunk);
      if (stopped) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } catch (err) {
    const isAbort =
      abortController.signal.aborted ||
      (err instanceof Error && err.name === "AbortError") ||
      (err instanceof Error && err.cause instanceof Error && err.cause.name === "AbortError");
    if (!isAbort) {
      throw err;
    }
  } finally {
    if (!stopped) {
      const tail = decoder.decode();
      if (tail) parser.write(tail);
      parser.close();
      finishTime = performance.now();
    }
    reader.releaseLock();
  }

  updatePeakMem();
  const endMem = process.memoryUsage();
  const elapsedMs = Math.max(1, finishTime - startTime);
  const parseOnlyMs = Math.max(1, finishTime - (firstChunkTime || startTime));

  // Finalize 3 diverse sample records (deduplicated by stream record index)
  const chosen: Array<{ idx: number; rec: RawRecord }> = [];
  const chosenIndices = new Set<number>();
  const addChosen = (entry: { idx: number; rec: RawRecord }, reason: string): void => {
    if (chosen.length >= 3 || chosenIndices.has(entry.idx)) return;
    chosenIndices.add(entry.idx);
    chosen.push(entry);
    sampleReasons.push(`${reason} (record #${entry.idx})`);
  };

  if (kind === "parc") {
    if (firstEarlyRecord) {
      addChosen(firstEarlyRecord, "Early record (sparse/older category)");
    }
    if (passengerIceRecord) {
      addChosen(passengerIceRecord, "Passenger car (M1, ICE with INFCO2)");
    }
    if (modernWltpOrEvRecord) {
      addChosen(modernWltpOrEvRecord, "Modern WLTP/electric-populated vehicle");
    }
    for (const fallback of sampleRecords) {
      addChosen(fallback, "Fallback diverse record");
    }
  } else {
    const opEntries = [...seenDeltaCodeops.entries()];
    if (opEntries.length >= 3) {
      for (const [op, entry] of opEntries.slice(0, 3)) {
        addChosen(entry, `Distinct CODEOP='${op}'`);
      }
    } else {
      for (const [op, entry] of opEntries) {
        addChosen(entry, `Distinct CODEOP='${op}'`);
      }
      if (modernWltpOrEvRecord) {
        addChosen(modernWltpOrEvRecord, "WLTP/electric-populated delta record");
      }
      if (passengerIceRecord) {
        addChosen(passengerIceRecord, "M1 ICE delta record (INFCO2 populated)");
      }
      for (const fallback of deltaDistinctSamples) {
        addChosen(fallback, "Fallback record from sample window");
      }
    }
  }

  await mkdir(path.dirname(sampleOutPath), { recursive: true });
  const samplePayload = {
    _meta: {
      dataset: label,
      sourceFile: resource.title,
      sourceUrl: resource.url,
      sourceLastModified: resource.last_modified,
      recordsSampledFromStream: recordCount,
      sanitization: "Empty XML tags mapped to null; whitespace trimmed. No VIN, license plate, or owner PII fields exist in the source XML.",
      sampleSelectionReasons: sampleReasons,
    },
    samples: chosen.slice(0, 3).map((e) => sanitizeRecord(e.rec)),
  };
  await writeFile(sampleOutPath, JSON.stringify(samplePayload, null, 2) + "\n", "utf8");

  // Collect duplicate/mismatch maps
  const normalizedVariantGroups: Array<{ normalized: string; variants: Record<string, number> }> =
    [];
  for (const [normalized, variants] of libmrqByNorm.entries()) {
    if (variants.size > 1) {
      normalizedVariantGroups.push({ normalized, variants: mapToRecord(variants) });
    }
  }

  const codmrqToMultipleLibmrq: Array<{ codmrq: string; libmrqs: Record<string, number> }> = [];
  for (const [codmrq, libmrqs] of codmrqToLibmrq.entries()) {
    if (libmrqs.size > 1) {
      codmrqToMultipleLibmrq.push({ codmrq, libmrqs: mapToRecord(libmrqs) });
    }
  }

  const libmrqToMultipleCodmrq: Array<{ libmrq: string; codmrqs: Record<string, number> }> = [];
  for (const [libmrq, codmrqs] of libmrqToCodmrq.entries()) {
    if (codmrqs.size > 1) {
      libmrqToMultipleCodmrq.push({ libmrq, codmrqs: mapToRecord(codmrqs) });
    }
  }

  const libcarDuplicateInsensitiveGroups: Array<{
    normalized: string;
    variants: Record<string, number>;
  }> = [];
  for (const [normalized, variants] of libcarByNorm.entries()) {
    if (variants.size > 1) {
      libcarDuplicateInsensitiveGroups.push({ normalized, variants: mapToRecord(variants) });
    }
  }

  const codcrbToMultipleLibcrb: Array<{ codcrb: string; libcrbs: Record<string, number> }> = [];
  for (const [codcrb, libcrbs] of codcrbToLibcrb.entries()) {
    if (libcrbs.size > 1) {
      codcrbToMultipleLibcrb.push({ codcrb, libcrbs: mapToRecord(libcrbs) });
    }
  }

  const libcrbToMultipleCodcrb: Array<{ libcrb: string; codcrbs: Record<string, number> }> = [];
  for (const [libcrb, codcrbs] of libcrbToCodcrb.entries()) {
    if (codcrbs.size > 1) {
      libcrbToMultipleCodcrb.push({ libcrb, codcrbs: mapToRecord(codcrbs) });
    }
  }

  const nonAsciiFieldCounts: Record<string, number> = {};
  const fieldStatsObj: Record<string, FieldStats> = {};
  for (const f of fieldOrder) {
    const st = fieldStatsMap.get(f)!;
    fieldStatsObj[f] = st;
    if (st.nonAsciiCount > 0) nonAsciiFieldCounts[f] = st.nonAsciiCount;
  }

  const piiRegex = /VIN|CHASSIS|PLAQUE|IMMAT|PLATE|OWNER|PROPRIO|NOM|PRENOM|ADDR|RUE|EMAIL|TEL/i;
  const potentialPiiTags = fieldOrder.filter((f) => piiRegex.test(f));

  return {
    label,
    resource,
    xmlDeclaration: xmlDeclaration || '<?xml version="1.0" encoding="UTF-8"?>',
    rootTag,
    recordTag,
    benchmark: {
      recordsParsed: recordCount,
      bytesDownloaded,
      mbDownloaded: toMb(bytesDownloaded),
      elapsedMs: Number(elapsedMs.toFixed(1)),
      parseOnlyMs: Number(parseOnlyMs.toFixed(1)),
      recordsPerSec: Math.round(recordCount / (elapsedMs / 1000)),
      parseOnlyRecordsPerSec: Math.round(recordCount / (parseOnlyMs / 1000)),
      startRssMb: toMb(startMem.rss),
      peakRssMb: toMb(peakRss),
      endRssMb: toMb(endMem.rss),
      peakHeapUsedMb: toMb(peakHeapUsed),
      endHeapUsedMb: toMb(endMem.heapUsed),
    },
    fieldOrder,
    fieldStats: fieldStatsObj,
    orderingBias: {
      firstRecordSummary,
      lastRecordSummary,
    },
    libmrq: {
      emptyCount: libmrqEmpty,
      placeholderCounts: mapToRecord(libmrqPlaceholders),
      leadingTrailingWsExamples: libmrqWsExamples,
      nonAsciiExamples: libmrqNonAsciiExamples,
      normalizedVariantGroups: normalizedVariantGroups.slice(0, 20),
      codmrqToMultipleLibmrq: codmrqToMultipleLibmrq.slice(0, 20),
      libmrqToMultipleCodmrq: libmrqToMultipleCodmrq.slice(0, 20),
      topValues: topEntries(libmrqCounts, 15),
    },
    typcom: {
      emptyCount: typcomEmpty,
      placeholderCounts: mapToRecord(typcomPlaceholders),
      leadingTrailingWsExamples: typcomWsExamples,
      nonAsciiExamples: typcomNonAsciiExamples,
      mixedCaseExamples: typcomMixedCaseExamples,
      weirdCharExamples: typcomWeirdCharExamples,
      longestExamples: [...typcomLongestSet].sort((a, b) => b.length - a.length).slice(0, 10),
      topValues: topEntries(typcomCounts, 15),
    },
    dates: dateStats,
    dateAnomalies,
    numerics: numericStats,
    numericAnomalies: {
      mvidGreaterThanMmaCount,
      mvidGreaterThanMmaExamples,
      pkwZeroOnMotorizedCount,
      pkwZeroOnMotorizedExamples,
      nonIntegerWeightExamples,
    },
    casingAndEncoding: {
      libcarCasingCounts,
      libcarAllUpperExamples,
      libcarMixedExamples,
      libcarDuplicateInsensitiveGroups: libcarDuplicateInsensitiveGroups.slice(0, 20),
      coulTopValues: topEntries(coulCounts, 20),
      eunormTopValues: topEntries(eunormCounts, 20),
      mojibakeExamples,
      controlCharExamples,
      doubleSpaceExamples,
      replacementCharExamples,
      nonAsciiFieldCounts,
    },
    distributions: {
      codeop: topEntries(distCodeop, 20),
      catstc: topEntries(distCatstc, 20),
      cateu: topEntries(distCateu, 20),
      codcrbLibcrb: topEntries(distCodcrbLibcrb, 30),
      codcrbToMultipleLibcrb: codcrbToMultipleLibcrb.slice(0, 20),
      libcrbToMultipleCodcrb: libcrbToMultipleCodcrb.slice(0, 20),
      induti: topEntries(distInduti, 20),
      infouti: topEntries(distInfouti, 20),
      lo: topEntries(distLo, 10),
      i4x4: topEntries(distI4x4, 10),
      abs: topEntries(distAbs, 10),
      asr: topEntries(distAsr, 10),
      paypvn: topEntries(distPaypvn, 20),
    },
    potentialPiiTags,
    sampleReasons,
  };
}

async function main(): Promise<void> {
  console.log("=== Resolving live metadata from data.public.lu ===");
  const parcFiles = await resolveLatestFiles(DATASETS.parc.apiUrl);
  const deltaFiles = await resolveLatestFiles(DATASETS.delta.apiUrl);

  console.log("Parc latest XML:", JSON.stringify(parcFiles.latestXml));
  console.log("Parc latest PDF:", JSON.stringify(parcFiles.latestPdf));
  console.log("Delta latest XML:", JSON.stringify(deltaFiles.latestXml));
  console.log("Delta latest PDF:", JSON.stringify(deltaFiles.latestPdf));

  console.log("\n=== Streaming Parc Automobile (first 5,000 records) ===");
  const parcReport = await probeStream(
    "parc",
    DATASETS.parc.label,
    parcFiles.latestXml,
    DATASETS.parc.sampleOut,
  );

  console.log("\n=== Streaming Opérations Delta (first 5,000 records) ===");
  const deltaReport = await probeStream(
    "delta",
    DATASETS.delta.label,
    deltaFiles.latestXml,
    DATASETS.delta.sampleOut,
  );

  // Full structured JSON printed cleanly between markers for inspection
  console.log("\n=== PROBE_REPORT_JSON_START ===");
  console.log(JSON.stringify({ parc: parcReport, delta: deltaReport }, null, 2));
  console.log("=== PROBE_REPORT_JSON_END ===");

  // Compact human summary
  for (const r of [parcReport, deltaReport]) {
    const b = r.benchmark;
    console.log(
      `\n[${r.label}] ${b.recordsParsed} rows | ${b.mbDownloaded} MB streamed | ${b.elapsedMs} ms total (${b.recordsPerSec} rows/s) | ${b.parseOnlyMs} ms parse (${b.parseOnlyRecordsPerSec} rows/s) | RSS start=${b.startRssMb} MB, peak=${b.peakRssMb} MB | Peak Heap=${b.peakHeapUsedMb} MB`,
    );
  }
  console.log(
    `\nSamples written to:\n  - ${DATASETS.parc.sampleOut}\n  - ${DATASETS.delta.sampleOut}`,
  );
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
