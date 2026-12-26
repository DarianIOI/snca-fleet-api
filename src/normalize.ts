export type FuelGroup =
  | "BEV"
  | "PHEV"
  | "HEV"
  | "PETROL"
  | "DIESEL"
  | "GAS_ALT"
  | "OTHER"
  | "UNKNOWN";

export type RawXmlRecord = Record<string, string | undefined>;

export interface NormalizedVehicleBase {
  category_national_code: string | null;
  bodywork_code: string | null;
  bodywork_raw: string | null;
  bodywork_normalized: string | null;
  category_eu_raw: string | null;
  category_eu: string | null;
  color_raw: string | null;
  color_normalized: string | null;
  use_indication_code: string | null;
  origin_country_raw: string | null;
  origin_country: string | null;
  brand_code: string | null;
  brand_raw: string | null;
  brand_normalized: string | null;
  factory_type: string | null;
  model_raw: string | null;
  model_normalized: string | null;
  pvr_number: string | null;
  pvr_variant: string | null;
  pvr_version: string | null;
  first_registration_date: string | null;
  first_registration_lu_date: string | null;
  owner_registration_date: string | null;
  off_road_date: string | null;
  mass_running_order_kg: number | null;
  mass_max_laden_kg: number | null;
  mass_combination_max_kg: number | null;
  mass_coupling_max_kg: number | null;
  mass_towable_unbraked_kg: number | null;
  mass_towable_braked_kg: number | null;
  seats_standing: number | null;
  seats_sitting: number | null;
  length_mm: number | null;
  width_mm: number | null;
  height_mm: number | null;
  axles_simple: number | null;
  axles_tandem: number | null;
  axles_tridem: number | null;
  wheelbase_max_mm: number | null;
  track_axle1_mm: number | null;
  track_axle2_mm: number | null;
  engine_type: string | null;
  fuel_code: string | null;
  fuel_label: string | null;
  fuel_group: FuelGroup;
  cylinders: number | null;
  power_kw: string | null;
  engine_capacity_cc: string | null;
  keeper_type_code: string | null;
  co2_nedc_g_km: string | null;
  fuel_consumption_l_100km: string | null;
  particulates_g_km: string | null;
  nox_g_km: string | null;
  euro_norm: string | null;
  wltp_mass_kg: string | null;
  co2_wltp_g_km: string | null;
  wltp_electric_metric: string | null;
  electric_consumption_wh_km: string | null;
  electric_range_km: string | null;
  electric_net_power_kw: string | null;
}

export interface NormalizedParcRecord extends NormalizedVehicleBase {
  is_leasing_operational: boolean | null;
}

export interface NormalizedDeltaRecord extends NormalizedVehicleBase {
  operation_code: string;
}

/**
 * Extensible canonical brand dictionary keyed by uppercase / accent-stripped variants.
 * Expand after inspecting full 650k+ fleet data in Step 2 audit.
 */
export const BRAND_ALIASES: Record<string, string> = {
  MERCEDES: "MERCEDES-BENZ",
  "MERCEDES BENZ": "MERCEDES-BENZ",
  "MERCEDES-BENZ AG": "MERCEDES-BENZ",
  "DAIMLER-BENZ": "MERCEDES-BENZ",
  VW: "VOLKSWAGEN",
  "V.W.": "VOLKSWAGEN",
  "VOLKSWAGEN-VW": "VOLKSWAGEN",
  "J.C.B.": "JCB",
  "J.C.B": "JCB",
  "B.C.M.": "BCM",
  "B.C.M": "BCM",
  "B.M.W.": "BMW",
  "M.G.": "MG",
  CITROEN: "CITROEN",
  SKODA: "SKODA",
  "J DEERE": "JOHN DEERE",
  "J. DEERE": "JOHN DEERE",
  MCCORMICK: "MC CORMICK",
  "MASSEY FERGUSON": "MASSEY-FERGUSON",
  "ROLLS ROYCE": "ROLLS-ROYCE",
  "LAND-ROVER": "LAND ROVER",
  "ALFA-ROMEO": "ALFA ROMEO",
  "ASTON-MARTIN": "ASTON MARTIN",
  "HARLEY DAVIDSON": "HARLEY-DAVIDSON",
  "LYNK&CO": "LYNK & CO",
  "LYNK AND CO": "LYNK & CO",
  "SSANG YONG": "SSANGYONG",
  "DS AUTOMOBILES": "DS",
  // Added from Step 2 full 633,954-row fleet audit
  "VAN HOOL": "VAN-HOOL",
  "DONG FENG": "DONGFENG",
  "L.M.C.": "LMC",
  "V.E.B.": "VEB",
  "E.F.S.": "EFS",
  "F.N.": "FN",
  "P.F.T.": "PFT",
  "A.C.M.A.": "ACMA",
  "B.C.W.": "BCW",
  "A.M.C.": "AMC",
  ALKO: "AL-KO",
  "DE LOREAN": "DELOREAN",
  "JET LOADER": "JETLOADER",
  "SAME DEUTZ-FAHR": "SAME-DEUTZ-FAHR",
  "MA.TRA": "MATRA",
  "OPEL AUTOMOBILE GMBH": "OPEL",
  "INT.HARV.IHC": "INTERNATIONAL HARVESTER",
  "INTER. HARVESTER": "INTERNATIONAL HARVESTER",
};

const BRAND_PLACEHOLDERS = new Set([
  "-",
  "--",
  "*",
  "0",
  ".",
  "/",
  "?",
  "INCONNU",
  "UNKNOWN",
  "N/A",
  "NA",
  "NONE",
  "NULL",
]);

const MODEL_PLACEHOLDERS = new Set([
  "INCONNU",
  "UNKNOWN",
  "N/A",
  "NA",
  "NONE",
  "NULL",
  "SANS",
  "NON-SPECIFIE",
  "NON SPECIFIE",
  "NON-SPECIFIEE",
  "NON SPECIFIEE",
]);

const TRAILING_COUNTRY_TAG_RE =
  /\s*\((?:D|F|USA|US|J|JP|B|BE|NL|I|IT|E|ES|GB|UK|CH|A|AT|S|SE|CZ|PL|KR|CN|EU|LU|DE|FR|PT|DK|NO|FI|RO|HU|SK|SI|TR|CA|BR|IN|TW|AU|ZA)\)\s*$/i;

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

function cleanRaw(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.replace(/\0/g, "").trim();
  return trimmed.length === 0 ? null : trimmed;
}

function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function stripDiacritics(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Parses SNCA YYYYMMDD dates into ISO YYYY-MM-DD.
 * Returns null for empty or invalid calendar dates without throwing.
 */
export function parseSncaDate(raw: string | undefined): string | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned || !/^\d{8}$/.test(cleaned)) {
    return null;
  }

  const year = Number(cleaned.slice(0, 4));
  const month = Number(cleaned.slice(4, 6));
  const day = Number(cleaned.slice(6, 8));

  if (year < 1800 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }

  return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 6)}-${cleaned.slice(6, 8)}`;
}

/**
 * Canonicalizes manufacturer names (LIBMRQ).
 */
export function normalizeBrand(raw: string | undefined): string | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return null;

  const upper = collapseSpaces(cleaned).toUpperCase();
  if (BRAND_PLACEHOLDERS.has(upper) || /^[\s*\-./?]+$/.test(upper)) {
    return null;
  }

  const withoutCountry = collapseSpaces(upper.replace(TRAILING_COUNTRY_TAG_RE, ""));
  if (!withoutCountry || BRAND_PLACEHOLDERS.has(withoutCountry)) {
    return null;
  }

  if (BRAND_ALIASES[withoutCountry]) {
    return BRAND_ALIASES[withoutCountry];
  }

  const asciiKey = stripDiacritics(withoutCountry);
  if (BRAND_ALIASES[asciiKey]) {
    return BRAND_ALIASES[asciiKey];
  }

  return withoutCountry;
}

/**
 * Cleans commercial model names (TYPCOM).
 */
export function normalizeModel(raw: string | undefined): string | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return null;

  const collapsed = collapseSpaces(cleaned).replace(/\s+,/g, ",");
  const upperNoAccents = stripDiacritics(collapsed).toUpperCase();

  if (/^[\s*\-./?]+$/.test(collapsed) || MODEL_PLACEHOLDERS.has(upperNoAccents)) {
    return null;
  }

  return collapsed;
}

/**
 * Normalizes bodywork descriptions (LIBCAR), fixing the known SNCA typo.
 */
export function normalizeBodywork(raw: string | undefined): string | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return null;

  return collapseSpaces(cleaned).replace(/\bcarroserrie\b/gi, (match) => {
    if (match === match.toUpperCase()) return "CARROSSERIE";
    if (match[0] === match[0].toUpperCase()) return "Carrosserie";
    return "carrosserie";
  });
}

/**
 * Normalizes colors (COUL), mapping "Non-spécifiée" to null.
 */
export function normalizeColor(raw: string | undefined): string | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return null;

  const collapsed = collapseSpaces(cleaned);
  if (/^non[- ]sp[ée]cifi[ée]e?$/i.test(collapsed)) {
    return null;
  }

  return collapsed;
}

/**
 * Normalizes sentinel codes such as CATEU = "ZZ" or PAYPVN = "ZZ" to null.
 */
export function normalizeSentinelCode(raw: string | undefined): string | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return null;

  const upper = cleaned.toUpperCase();
  if (upper === "ZZ") {
    return null;
  }

  return upper;
}

/**
 * Rolls up SNCA post-TRVIM CODCRB/LIBCRB fuel values into standardized buckets.
 * HEV is evaluated before GAS_ALT so NOVC-HEV 13 (petrol+LPG hybrid) stays HEV.
 */
export function normalizeFuelGroup(
  fuelCodeRaw: string | undefined,
  fuelLabelRaw?: string | undefined,
): FuelGroup {
  const code = stripDiacritics(cleanRaw(fuelCodeRaw) ?? "").toUpperCase();
  const label = stripDiacritics(cleanRaw(fuelLabelRaw) ?? "").toUpperCase();

  if (!code && !label) {
    return "UNKNOWN";
  }

  if (code === "PEV" || code.startsWith("PEV ") || label.includes("PUR ELECTRIQUE")) {
    return "BEV";
  }

  if (code.startsWith("OVC-HEV") || label.includes("PLUG-IN")) {
    return "PHEV";
  }

  if (code.startsWith("NOVC-HEV") || code.includes("HEV") || label.includes("HYBRIDE")) {
    return "HEV";
  }

  if (
    code.startsWith("DUAL") ||
    /\b(LPG|GPL|CNG|GNV|LNG|E85|FCEV|H2)\b/.test(code) ||
    /\b(LPG|GPL|CNG|GNV|LNG|E85|HYDROG|ETHANOL|BI-CARBURATION)\b/.test(label)
  ) {
    return "GAS_ALT";
  }

  if (code === "STD 10" || label.includes("ESSENCE") || label.includes("PETROL")) {
    return "PETROL";
  }

  if (code === "STD 20" || label.includes("DIESEL") || label.includes("GAZOLE")) {
    return "DIESEL";
  }

  return "OTHER";
}

/**
 * Safely parses an integer fitting PostgreSQL INTEGER (int32).
 * Accepts optional ".0" trailing decimal representation.
 */
export function parseIntSafe(raw: string | undefined): number | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return null;

  const normalized = cleaned.replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) {
    return null;
  }

  const num = Number(normalized);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < INT32_MIN || num > INT32_MAX) {
    return null;
  }

  return num;
}

/**
 * Safely parses a decimal string for PostgreSQL NUMERIC columns.
 * Supports decimal commas (e.g. "3,8" -> "3.8").
 */
export function parseNumericSafe(raw: string | undefined): string | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return null;

  const normalized = cleaned.replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) {
    return null;
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return null;
  }

  return normalized;
}

/**
 * Parses SNCA boolean flag fields (e.g. LO: "1" = true, "0" = false).
 */
export function parseBooleanFlag(raw: string | undefined): boolean | null {
  const cleaned = cleanRaw(raw);
  if (!cleaned) return null;

  const lower = cleaned.toLowerCase();
  if (lower === "1" || lower === "true") return true;
  if (lower === "0" || lower === "false") return false;
  return null;
}

function normalizeBase(raw: RawXmlRecord): NormalizedVehicleBase {
  const bodyworkRaw = cleanRaw(raw.LIBCAR);
  const categoryEuRaw = cleanRaw(raw.CATEU);
  const colorRaw = cleanRaw(raw.COUL);
  const originCountryRaw = cleanRaw(raw.PAYPVN);
  const brandRaw = cleanRaw(raw.LIBMRQ);
  const modelRaw = cleanRaw(raw.TYPCOM);
  const fuelCode = cleanRaw(raw.CODCRB);
  const fuelLabel = cleanRaw(raw.LIBCRB);

  return {
    category_national_code: cleanRaw(raw.CATSTC),
    bodywork_code: cleanRaw(raw.CODCAR),
    bodywork_raw: bodyworkRaw,
    bodywork_normalized: normalizeBodywork(raw.LIBCAR),
    category_eu_raw: categoryEuRaw,
    category_eu: normalizeSentinelCode(raw.CATEU),
    color_raw: colorRaw,
    color_normalized: normalizeColor(raw.COUL),
    use_indication_code: cleanRaw(raw.INDUTI),
    origin_country_raw: originCountryRaw,
    origin_country: normalizeSentinelCode(raw.PAYPVN),
    brand_code: cleanRaw(raw.CODMRQ),
    brand_raw: brandRaw,
    brand_normalized: normalizeBrand(raw.LIBMRQ),
    factory_type: cleanRaw(raw.TYPUSI),
    model_raw: modelRaw,
    model_normalized: normalizeModel(raw.TYPCOM),
    pvr_number: cleanRaw(raw.PVRNUM),
    pvr_variant: cleanRaw(raw.PVRVAR),
    pvr_version: cleanRaw(raw.PVRVER),
    first_registration_date: parseSncaDate(raw.DATCIRPRM),
    first_registration_lu_date: parseSncaDate(raw.DATCIR_GD),
    owner_registration_date: parseSncaDate(raw.DATCIR),
    off_road_date: parseSncaDate(raw.DATHORCIR),
    mass_running_order_kg: parseIntSafe(raw.MVID),
    mass_max_laden_kg: parseIntSafe(raw.MMA),
    mass_combination_max_kg: parseIntSafe(raw.MMAENS),
    mass_coupling_max_kg: parseIntSafe(raw.MMAATT),
    mass_towable_unbraked_kg: parseIntSafe(raw.MMARSF),
    mass_towable_braked_kg: parseIntSafe(raw.MMARAF),
    seats_standing: parseIntSafe(raw.PLADEB),
    seats_sitting: parseIntSafe(raw.PLAASS),
    length_mm: parseIntSafe(raw.LON),
    width_mm: parseIntSafe(raw.LAR),
    height_mm: parseIntSafe(raw.HAU),
    axles_simple: parseIntSafe(raw.ESSIM),
    axles_tandem: parseIntSafe(raw.ESTAN),
    axles_tridem: parseIntSafe(raw.ESTRI),
    wheelbase_max_mm: parseIntSafe(raw.EMPMAX),
    track_axle1_mm: parseIntSafe(raw.LARES1),
    track_axle2_mm: parseIntSafe(raw.LARES2),
    engine_type: cleanRaw(raw.TYPMOT),
    fuel_code: fuelCode,
    fuel_label: fuelLabel,
    fuel_group: normalizeFuelGroup(raw.CODCRB, raw.LIBCRB),
    cylinders: parseIntSafe(raw.NBRCYL),
    power_kw: parseNumericSafe(raw.PKW),
    engine_capacity_cc: parseNumericSafe(raw.CYD),
    keeper_type_code: cleanRaw(raw.INFOUTI),
    co2_nedc_g_km: parseNumericSafe(raw.INFCO2),
    fuel_consumption_l_100km: parseNumericSafe(raw.L100KM),
    particulates_g_km: parseNumericSafe(raw.INFPARTICULE),
    nox_g_km: parseNumericSafe(raw.INFNOX),
    euro_norm: cleanRaw(raw.EUNORM),
    wltp_mass_kg: parseNumericSafe(raw.mWLTP),
    co2_wltp_g_km: parseNumericSafe(raw.CO2WLTP),
    wltp_electric_metric: parseNumericSafe(raw.eWLTP),
    electric_consumption_wh_km: parseNumericSafe(raw.CONSELEC),
    electric_range_km: parseNumericSafe(raw.AUTOELEC),
    electric_net_power_kw: parseNumericSafe(raw.PKWELECNET),
  };
}

export function normalizeParcRecord(raw: RawXmlRecord): NormalizedParcRecord {
  return {
    ...normalizeBase(raw),
    is_leasing_operational: parseBooleanFlag(raw.LO),
  };
}

export function normalizeDeltaRecord(raw: RawXmlRecord): NormalizedDeltaRecord {
  const opCode = (cleanRaw(raw.CODEOP) ?? "").toUpperCase();
  return {
    operation_code: opCode,
    ...normalizeBase(raw),
  };
}
