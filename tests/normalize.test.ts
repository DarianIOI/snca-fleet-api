import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeBodywork,
  normalizeBrand,
  normalizeColor,
  normalizeDeltaRecord,
  normalizeFuelGroup,
  normalizeModel,
  normalizeParcRecord,
  normalizeSentinelCode,
  parseBooleanFlag,
  parseIntSafe,
  parseNumericSafe,
  parseSncaDate,
} from "../src/normalize.js";

describe("parseSncaDate", () => {
  it("parses valid YYYYMMDD dates including historic and leap years", () => {
    assert.equal(parseSncaDate("19731221"), "1973-12-21");
    assert.equal(parseSncaDate("20261102"), "2026-11-02");
    assert.equal(parseSncaDate("18950317"), "1895-03-17");
    assert.equal(parseSncaDate("20240229"), "2024-02-29");
  });

  it("returns null for empty or invalid dates without throwing", () => {
    assert.equal(parseSncaDate(""), null);
    assert.equal(parseSncaDate(undefined), null);
    assert.equal(parseSncaDate("20250229"), null);
    assert.equal(parseSncaDate("20261301"), null);
    assert.equal(parseSncaDate("00000000"), null);
    assert.equal(parseSncaDate("2026-11-02"), null);
    assert.equal(parseSncaDate("abc"), null);
  });
});

describe("normalizeBrand", () => {
  it("canonicalizes aliases, punctuation variants, diacritics, and trailing country tags", () => {
    assert.equal(normalizeBrand("MERCEDES"), "MERCEDES-BENZ");
    assert.equal(normalizeBrand("  MERCEDES-BENZ  "), "MERCEDES-BENZ");
    assert.equal(normalizeBrand("MERCEDES BENZ"), "MERCEDES-BENZ");
    assert.equal(normalizeBrand("FORD (D)"), "FORD");
    assert.equal(normalizeBrand("FORD (USA)"), "FORD");
    assert.equal(normalizeBrand("J.C.B."), "JCB");
    assert.equal(normalizeBrand("B.C.M."), "BCM");
    assert.equal(normalizeBrand("VW"), "VOLKSWAGEN");
    assert.equal(normalizeBrand("CITROËN"), "CITROEN");
    assert.equal(normalizeBrand("ŠKODA"), "SKODA");
    assert.equal(normalizeBrand("J DEERE"), "JOHN DEERE");
  });

  it("maps placeholders and empty strings to null", () => {
    assert.equal(normalizeBrand("-"), null);
    assert.equal(normalizeBrand("*"), null);
    assert.equal(normalizeBrand("0"), null);
    assert.equal(normalizeBrand(""), null);
    assert.equal(normalizeBrand("   "), null);
    assert.equal(normalizeBrand(undefined), null);
  });

  it("canonicalizes all 18 full-fleet audit brand aliases", () => {
    assert.equal(normalizeBrand("VAN HOOL"), "VAN-HOOL");
    assert.equal(normalizeBrand("DONG FENG"), "DONGFENG");
    assert.equal(normalizeBrand("L.M.C."), "LMC");
    assert.equal(normalizeBrand("V.E.B."), "VEB");
    assert.equal(normalizeBrand("E.F.S."), "EFS");
    assert.equal(normalizeBrand("F.N."), "FN");
    assert.equal(normalizeBrand("P.F.T."), "PFT");
    assert.equal(normalizeBrand("A.C.M.A."), "ACMA");
    assert.equal(normalizeBrand("B.C.W."), "BCW");
    assert.equal(normalizeBrand("A.M.C."), "AMC");
    assert.equal(normalizeBrand("ALKO"), "AL-KO");
    assert.equal(normalizeBrand("DE LOREAN"), "DELOREAN");
    assert.equal(normalizeBrand("JET LOADER"), "JETLOADER");
    assert.equal(normalizeBrand("SAME DEUTZ-FAHR"), "SAME-DEUTZ-FAHR");
    assert.equal(normalizeBrand("MA.TRA"), "MATRA");
    assert.equal(normalizeBrand("OPEL AUTOMOBILE GMBH"), "OPEL");
    assert.equal(normalizeBrand("INT.HARV.IHC"), "INTERNATIONAL HARVESTER");
    assert.equal(normalizeBrand("INTER. HARVESTER"), "INTERNATIONAL HARVESTER");
  });
});

describe("normalizeModel", () => {
  it("collapses repeated spaces and fixes spaces before commas while keeping valid symbols", () => {
    assert.equal(normalizeModel("GLE 300  D 4MATIC COUPE"), "GLE 300 D 4MATIC COUPE");
    assert.equal(normalizeModel("TUCSON , IX35"), "TUCSON, IX35");
    assert.equal(normalizeModel("3,8S"), "3,8S");
    assert.equal(normalizeModel("UP!"), "UP!");
    assert.equal(normalizeModel("  MODEL Y  "), "MODEL Y");
  });

  it("converts placeholder junk to null", () => {
    assert.equal(normalizeModel("*"), null);
    assert.equal(normalizeModel("-"), null);
    assert.equal(normalizeModel("*    *********"), null);
    assert.equal(normalizeModel(""), null);
    assert.equal(normalizeModel("INCONNU"), null);
    assert.equal(normalizeModel(undefined), null);
  });
});

describe("normalizeFuelGroup", () => {
  it("maps all 11 observed SNCA CODCRB/LIBCRB pairs accurately", () => {
    assert.equal(normalizeFuelGroup("STD 20", "Standard Diesel"), "DIESEL");
    assert.equal(normalizeFuelGroup("STD 10", "Standard Essence"), "PETROL");
    assert.equal(normalizeFuelGroup("STD 90", "Standard Autre / Non spécifié"), "OTHER");
    assert.equal(normalizeFuelGroup("PEV", "Pur Electrique"), "BEV");
    assert.equal(normalizeFuelGroup("NOVC-HEV 10", "Hybride Electrique Essence"), "HEV");
    assert.equal(normalizeFuelGroup("OVC-HEV 10", "Plug-in Hybride Electrique Essence"), "PHEV");
    assert.equal(normalizeFuelGroup("NOVC-HEV 20", "Hybride Electrique Diesel"), "HEV");
    assert.equal(normalizeFuelGroup("OVC-HEV 20", "Plug-in Hybride Electrique Diesel"), "PHEV");
    assert.equal(normalizeFuelGroup("DUAL 13", "Bi-Carburation Essence + LPG"), "GAS_ALT");
    assert.equal(normalizeFuelGroup("NOVC-HEV 13", "Hybride Electrique Essence + LPG"), "HEV");
    assert.equal(normalizeFuelGroup("DUAL 16", "Bi-Carburation Superéthanol (E85)"), "GAS_ALT");
  });

  it("handles hydrogen, CNG, and missing fuel fields", () => {
    assert.equal(normalizeFuelGroup("FCEV", "Hydrogène"), "GAS_ALT");
    assert.equal(normalizeFuelGroup("CNG", "Gaz naturel"), "GAS_ALT");
    assert.equal(normalizeFuelGroup("", ""), "UNKNOWN");
    assert.equal(normalizeFuelGroup(undefined, undefined), "UNKNOWN");
  });
});

describe("sentinels, typos, numerics, and booleans", () => {
  it("normalizes color, ZZ sentinels, and bodywork typo", () => {
    assert.equal(normalizeColor("Non-spécifiée"), null);
    assert.equal(normalizeColor("non specifie"), null);
    assert.equal(normalizeColor("Gris"), "Gris");
    assert.equal(normalizeSentinelCode("ZZ"), null);
    assert.equal(normalizeSentinelCode("zz"), null);
    assert.equal(normalizeSentinelCode("M1"), "M1");
    assert.equal(normalizeSentinelCode("LU"), "LU");
    assert.equal(normalizeBodywork("Carroserrie non définie"), "Carrosserie non définie");
    assert.equal(normalizeBodywork("CARROSERRIE"), "CARROSSERIE");
  });

  it("parses ints, numerics, and boolean flags safely", () => {
    assert.equal(parseIntSafe("1560.0"), 1560);
    assert.equal(parseIntSafe("0"), 0);
    assert.equal(parseIntSafe("3.8"), null);
    assert.equal(parseIntSafe("999999999999"), null);
    assert.equal(parseIntSafe(""), null);
    assert.equal(parseNumericSafe("0.0"), "0.0");
    assert.equal(parseNumericSafe("3,8"), "3.8");
    assert.equal(parseNumericSafe("1560.0"), "1560.0");
    assert.equal(parseNumericSafe("abc"), null);
    assert.equal(parseNumericSafe(""), null);
    assert.equal(parseBooleanFlag("1"), true);
    assert.equal(parseBooleanFlag("0"), false);
    assert.equal(parseBooleanFlag(""), null);
    assert.equal(parseBooleanFlag("2"), null);
  });
});

describe("record normalizers", () => {
  it("normalizes a Parc record matching docs/samples/parc_automobile_samples.json", () => {
    const rec = normalizeParcRecord({
      CATSTC: "80",
      LIBCAR: "PLATEAU AVEC RIDELLES",
      CATEU: "O1",
      COUL: "Non-spécifiée",
      PAYPVN: "ZZ",
      CODMRQ: "2243",
      LIBMRQ: "WESTFALIA",
      TYPCOM: "*",
      DATCIRPRM: "19731221",
      DATCIR_GD: "19731221",
      DATCIR: "20210617",
      MVID: "120",
      MMA: "600",
      PKW: "0.0",
      LO: "0",
      I4x4: "1",
    });

    assert.equal(rec.color_raw, "Non-spécifiée");
    assert.equal(rec.color_normalized, null);
    assert.equal(rec.origin_country_raw, "ZZ");
    assert.equal(rec.origin_country, null);
    assert.equal(rec.model_raw, "*");
    assert.equal(rec.model_normalized, null);
    assert.equal(rec.first_registration_date, "1973-12-21");
    assert.equal(rec.fuel_group, "UNKNOWN");
    assert.equal(rec.is_leasing_operational, false);
    assert.equal("I4x4" in rec, false);
  });

  it("normalizes a Delta record matching docs/samples/operations_delta_samples.json", () => {
    const rec = normalizeDeltaRecord({
      CODEOP: "h",
      CATSTC: "1",
      LIBCAR: "Voiture à hayon arrière",
      CATEU: "M1",
      COUL: "Noir",
      PAYPVN: "LU",
      CODMRQ: "1606",
      LIBMRQ: "PEUGEOT",
      TYPCOM: "207",
      DATCIRPRM: "20120418",
      DATCIR_GD: "20120418",
      DATCIR: "20250401",
      DATHORCIR: "20261102",
      MVID: "1305",
      MMA: "1664",
      CODCRB: "STD 20",
      LIBCRB: "Standard Diesel",
      PKW: "68.0",
      INFCO2: "98.0",
      L100KM: "3.8",
    });

    assert.equal(rec.operation_code, "H");
    assert.equal(rec.brand_normalized, "PEUGEOT");
    assert.equal(rec.off_road_date, "2026-11-02");
    assert.equal(rec.fuel_group, "DIESEL");
    assert.equal(rec.co2_nedc_g_km, "98.0");
    assert.equal(rec.fuel_consumption_l_100km, "3.8");
  });
});
