# Step 1 Report — SNCA Fleet & Delta Normalizer

> **Scope:** Environment audit, live `data.public.lu` metadata discovery, official SNCA PDF review (`v1.9.1`), and memory-safe streaming XML prototype (`scripts/probe_xml.ts`). No API server, database schema, or webhooks were created in Step 1.

---

## Environment Table

| Tool | Status | Version | Path |
| --- | --- | --- | --- |
| `node` | Installed | `v26.15.0` | `C:\Program Files\nodejs\node.exe` |
| `npm` | Installed | `11.21.3` | `C:\Program Files\nodejs\npm.ps1` |
| `python` | Installed | `Python 3.13.17` | `C:\Users\Darian\AppData\Local\Programs\Python\Python313\python.exe` |
| `py` | Launcher only | `No installed Python found!` | `C:\Users\Darian\AppData\Local\Programs\Python\Launcher\py.exe` |
| `psql` / PostgreSQL | **Not installed** | — | Not on `PATH` or in `C:\Program Files\PostgreSQL` |
| `docker` | **Not installed** | — | Not on `PATH` or in `C:\Program Files\Docker` |
| `git` | Installed | `git version 2.56.0.windows.4` | `C:\Program Files\Git\cmd\git.exe` |

**Notes:**
- **Database prerequisite:** Neither PostgreSQL (`psql`) nor Docker is currently installed; one of them will be needed before running Step 2 migrations and ingest.
- **Runtime choice (Node.js + TypeScript):** Keeping Node.js `v26.15.0` + TypeScript with `saxes` (zero-native-dependency streaming SAX parser with built-in TS types). Python `lxml.etree.iterparse` (C `libxml2`) can tokenize raw XML somewhat faster, but Node.js + `saxes` already parses **10,894–14,304 rows/s** with flat ~21 MB V8 heap / ~103 MB RSS and zero Windows C++ build toolchain friction, keeping ingestion, API, and webhooks in one typed codebase.

---

## Latest Files Found

Queried live from `https://data.public.lu/api/1/datasets/parc-automobile-du-luxembourg/` and `https://data.public.lu/api/1/datasets/operations-delta-des-vehicules-au-luxembourg/`.

| Dataset / Asset | Filename | Size | Last Modified (UTC) | Download URL |
| --- | --- | --- | --- | --- |
| Parc Automobile (XML) | `Parc_Automobile_202612.xml` | `891,640,493` bytes (`850.33 MB`) | `2026-12-04T08:40:49.639000+00:00` | https://download.data.public.lu/resources/parc-automobile-du-luxembourg/20261204-083738/parc-automobile-202612.xml |
| Opérations Delta (XML) | `Operations_Delta_202611.xml` | `33,140,808` bytes (`31.61 MB`) | `2026-12-04T08:35:49.366000+00:00` | https://download.data.public.lu/resources/operations-delta-des-vehicules-au-luxembourg/20261204-083530/operations-delta-202611.xml |
| Official SNCA Docs (PDF) | `Description_des_Donnees_Exportees_vers_Opendata_v.1.9.1.pdf` | `181,039` bytes (`176.80 KB`) | `2026-08-12T08:24:23.219000+00:00` | https://download.data.public.lu/resources/parc-automobile-du-luxembourg/20260812-082345/description-des-donnees-exportees-vers-opendata-v.1.9.1.pdf |

- The official SNCA v1.9.1 PDF is also attached to `operations-delta-des-vehicules-au-luxembourg` (identical `181,039` bytes, MD5 `d91f78becba12a9d39f7378db92c692a`, `last_modified`: `2026-08-12T08:22:36.712000+00:00`). Saved locally to `docs/Description_des_Donnees_Exportees_vers_Opendata_v.1.9.1.pdf`.
- 3 sanitized JSON sample records per dataset are saved in `docs/samples/parc_automobile_samples.json` and `docs/samples/operations_delta_samples.json` (empty XML tags mapped to `null`; no VIN, plate, or owner PII fields exist in either XML).

---

## XML Structure & Key Fields

Both files declare `<?xml version="1.0" encoding="UTF-8"?>` and contain **61 fields per record**, sharing 60 identical fields with a 1-field difference:

| Dataset | Root Tag | Record Tag | Exclusive Field |
| --- | --- | --- | --- |
| `Parc_Automobile_202612.xml` | `<VEHICLES>` | `<VEHICLE>` | `<LO>` (Operational leasing flag, at end of record) |
| `Operations_Delta_202611.xml` | `<OPERATIONS>` | `<OPERATION>` | `<CODEOP>` (Delta operation code, at start of record) |

### Full Field Dictionary (Mapped via SNCA PDF v1.9.1)

Key fields highlighted in **bold**.

| # | XML Tag | Dataset(s) | Non-Empty (Parc / Delta, of 5,000) | Plain-English Meaning (SNCA PDF v1.9.1) |
| --- | --- | --- | --- | --- |
| 1 | **`CODEOP`** | Delta only | — / 5,000 | **Delta operation type code** (`N`, `I`, `T`, `E`, `H`, `E1`; PDF lists it as `OPE`) |
| 2 | **`CATSTC`** | Both | 5,000 / 5,000 | **National vehicle category code** (replaced STATEC grouping on `01/11/2023`) |
| 3 | `CODCAR` | Both | 1,669 / 4,762 | European bodywork code |
| 4 | `LIBCAR` | Both | 1,669 / 4,762 | Bodywork label / wording (updated `01/11/2023`) |
| 5 | **`CATEU`** | Both | 5,000 / 5,000 | **European vehicle category code** (`M1`, `N1`, `L3e`, `O1`, `T1a`, etc.; `L`/`T` updated `01/11/2023`) |
| 6 | `COUL` | Both | 5,000 / 4,955 | Color (updated `01/11/2023`) |
| 7 | `INDUTI` | Both | 5,000 / 5,000 | Indication of use (`0`=None, `A`=Ambulance, `C`=Rental w/ driver, `D`=Tow truck, `F`=Driving school, `G`=Agri tractor, `I`=Industrial, `L`=Rental w/o driver, `M`=Motor-home, `P`=Fire truck, `R`=School bus, `S`=Emergency, `T`=Taxi, `U`=Industrial tractor, `X`=MMA>3500 Cat 59, `Z`=Fair vehicle) |
| 8 | `PAYPVN` | Both | 3,667 / 4,987 | Country of origin ISO code (`LU`, `DE`, `BE`, `FR`, etc.) |
| 9 | **`CODMRQ`** | Both | 5,000 / 5,000 | **Manufacturer numeric code** |
| 10 | **`LIBMRQ`** | Both | 5,000 / 5,000 | **Manufacturer / brand name** |
| 11 | `TYPUSI` | Both | 4,866 / 4,997 | Factory type (`Type usine`) |
| 12 | **`TYPCOM`** | Both | 4,451 / 4,942 | **Commercial model name** (`Désignation commerciale`) |
| 13 | `PVRNUM` | Both | 5,000 / 5,000 | EC type approval number (`Procès Verbal de Réception`) |
| 14 | `PVRVAR` | Both | 4,994 / 4,981 | Type approval variant |
| 15 | `PVRVER` | Both | 33 / 4,705 | Type approval version |
| 16 | **`DATCIRPRM`** | Both | 5,000 / 5,000 | **Date of first registration (anywhere)** (`YYYYMMDD`) |
| 17 | **`DATCIR_GD`** | Both | 5,000 / 5,000 | **Date of first registration in Luxembourg** (`YYYYMMDD`) |
| 18 | **`DATCIR`** | Both | 5,000 / 5,000 | **Date of current owner's registration certificate** (`YYYYMMDD`) |
| 19 | **`DATHORCIR`** | Both | 0 / 2,842 | **Off-road / deregistration declaration date** (`YYYYMMDD`) |
| 20 | `MVID` | Both | 4,999 / 4,993 | Mass in running order (kg) |
| 21 | `MMA` | Both | 1,975 / 4,951 | Technically permissible maximum laden mass (kg) |
| 22 | `MMAENS` | Both | 6 / 4,185 | Maximum laden mass of the combination (kg) |
| 23 | `MMAATT` | Both | 223 / 4,181 | Max static vertical mass at coupling point (kg) |
| 24 | `MMARSF` | Both | 5 / 4,126 | Max towable mass, unbraked trailer (kg) |
| 25 | `MMARAF` | Both | 5 / 4,124 | Max towable mass, braked trailer (kg) |
| 26 | `I4x4` | Both | 0 / 0 | 4x4 indicator *(deprecated since `01/11/2023`, no longer populated)* |
| 27 | `ABS` | Both | 0 / 0 | ABS indicator *(deprecated since `01/11/2023`)* |
| 28 | `ASR` | Both | 0 / 0 | ASR indicator *(deprecated since `01/11/2023`)* |
| 29 | `PLAAVA` | Both | 0 / 0 | Front seats *(deprecated since `01/11/2023`; merged into `PLAASS`)* |
| 30 | `PLAARR` | Both | 0 / 0 | Rear seats *(deprecated since `01/11/2023`; merged into `PLAASS`)* |
| 31 | `PLASAV` | Both | 0 / 0 | Specific front seats *(deprecated since `01/11/2023`)* |
| 32 | `PLASAR` | Both | 0 / 0 | Specific rear seats *(deprecated since `01/11/2023`)* |
| 33 | `PLADEB` | Both | 3 / 22 | Standing places |
| 34 | `PLAASS` | Both | 4,116 / 4,874 | Sitting places (now includes former `PLAAVA`/`PLAARR`) |
| 35 | `LON` | Both | 951 / 229 | Length (mm) |
| 36 | `LAR` | Both | 957 / 231 | Width (mm) |
| 37 | `HAU` | Both | 951 / 232 | Height (mm) |
| 38 | `ESSIM` | Both | 4,952 / 4,977 | Number of simple axles |
| 39 | `ESTAN` | Both | 75 / 72 | Number of tandem axles |
| 40 | `ESTRI` | Both | 1 / 19 | Number of tridem axles |
| 41 | `EMPMAX` | Both | 4 / 4,033 | Maximum wheelbase (mm) |
| 42 | `LARES1` | Both | 0 / 3,773 | Axle 1 track width (mm) |
| 43 | `LARES2` | Both | 0 / 3,769 | Axle 2 track width (mm) |
| 44 | `TYPMOT` | Both | 762 / 4,674 | Engine code as marked on the engine |
| 45 | **`CODCRB`** | Both | 4,116 / 4,874 | **Fuel / energy code** (post-TRVIM string codes; see legend below) |
| 46 | **`LIBCRB`** | Both | 4,116 / 4,874 | **Fuel / energy label** (French wording) |
| 47 | `NBRCYL` | Both | 4,103 / 4,275 | Number of cylinders |
| 48 | `PKW` | Both | 5,000 / 5,000 | Maximum net power (kW) |
| 49 | `CYD` | Both | 4,116 / 4,364 | Engine displacement / capacity (cm³) |
| 50 | `INFOUTI` | Both | 5,000 / 5,000 | Keeper type (`PP`=Natural person, `PM`=Legal entity/corporation, `NA`=Undefined) |
| 51 | **`INFCO2`** | Both | 0 / 2,155 | **NEDC combined CO2 emissions (g/km)** |
| 52 | `L100KM` | Both | 0 / 3,291 | Combined fuel consumption (l/100 km) |
| 53 | `INFPARTICULE` | Both | 0 / 2,342 | Exhaust particulate emissions (g/km) |
| 54 | `INFNOX` | Both | 0 / 3,065 | Exhaust NOx emissions (g/km) |
| 55 | `EUNORM` | Both | 0 / 4,015 | Euro exhaust emission standard |
| 56 | `mWLTP` | Both | 0 / 2,758 | WLTP mass / test mass *(added v1.5; omitted from PDF table)* |
| 57 | **`CO2WLTP`** | Both | 0 / 2,191 | **WLTP combined CO2 emissions (g/km)** *(added v1.5; omitted from PDF table)* |
| 58 | `eWLTP` | Both | 0 / 1,323 | WLTP electric energy/range metric *(added v1.5; omitted from PDF table)* |
| 59 | `CONSELEC` | Both | 0 / 822 | Electric energy consumption (Wh/km) |
| 60 | `AUTOELEC` | Both | 0 / 807 | Electric range (km) |
| 61 | `PKWELECNET` | Both | 0 / 854 | Net electric power of the vehicle (kW) |
| 62 | `LO` | Parc only | 5,000 / — | Operational leasing flag (`1`=True, `0`=False) |

### Key Code Legends

- **`CODEOP` (Delta operation types, from PDF §3[c] & observed counts in first 5,000 Delta rows):**
  - `H` — *Hors circulation* (Vehicle registration suspension / off-road): **2,124**
  - `N` — *Nouvelle Immatriculation* (New registration): **951**
  - `T` — *Transcription* (Transfer of registered keeper already in Luxembourg): **804**
  - `E1` — *Exportation* (Export, > 1 year): **656**
  - `I` — *Importation* (Import): **403**
  - `E` — *Exportation (immatriculé ≤ 1 an)* (Export within 1 year of registration): **62**
- **`CODCRB` / `LIBCRB` (Observed post-TRVIM fuel/energy codes across samples; clean 1-to-1 mapping):**
  - `STD 20` → `Standard Diesel` | `STD 10` → `Standard Essence` | `STD 90` → `Standard Autre / Non spécifié`
  - `PEV` → `Pur Electrique`
  - `NOVC-HEV 10` → `Hybride Electrique Essence` | `OVC-HEV 10` → `Plug-in Hybride Electrique Essence`
  - `NOVC-HEV 20` → `Hybride Electrique Diesel` | `OVC-HEV 20` → `Plug-in Hybride Electrique Diesel`
  - `DUAL 13` → `Bi-Carburation Essence + LPG` | `NOVC-HEV 13` → `Hybride Electrique Essence + LPG`
  - `DUAL 16` → `Bi-Carburation Superéthanol (E85)`
- **PDF vs. Live XML Documentation Drift:**
  - PDF names operation code `OPE`, but live XML uses `<CODEOP>`.
  - PDF example uses `<4X4>`, but live XML uses `<I4x4>`.
  - PDF example shows dates as `DD/MM/YYYY` (`04/03/2008`), but live XML uses `YYYYMMDD` (`20120418`).
  - PDF example shows numeric fuel code `2` / `DIESEL`, but live XML uses post-TRVIM codes like `STD 20` / `Standard Diesel`.
  - `mWLTP`, `CO2WLTP`, and `eWLTP` are listed in the PDF v1.5 changelog but missing from the PDF column table on pp. 2–3.

---

## Dirty Data Spotted (in the 5,000-row sample)

- **Severe sample ordering bias:**
  - First 5,000 rows of `Parc_Automobile_202612.xml` are exclusively **pre-1994 vehicles** (`DATCIRPRM` `18950317`–`19930427`), skewed toward agricultural tractors (`CATSTC=20`: 1,674; `21`: 904; `23`: 152), trailers (`80`: 742; `81`: 139), and mopeds/motorcycles (`67`: 283; `60`: 248). Every emissions/WLTP/EV column and `DATHORCIR` is `0/5,000`.
  - First 5,000 rows of `Operations_Delta_202611.xml` span **all 6 `CODEOP` types** across **`20261102`–`20261106`** (grouped chronologically by operation day), heavily representing modern passenger cars (`M1`: 3,868) and WLTP/EV fields.
- **Duplicate/split brand names (`LIBMRQ`) & ambiguous `CODMRQ` codes:**
  - Same real-world brand split across multiple labels: Delta has `MERCEDES-BENZ` (277) vs `MERCEDES` (219), and `FORD (D)` (112) vs `FORD` (104).
  - Punctuation variants in Parc: `BCM` (1) vs `B.C.M.` (1); `J.C.B.` (8) vs `JCB` (1).
  - Same `LIBMRQ` mapped to **multiple distinct `CODMRQ` IDs**: Parc has `MC CORMICK` (`1384`: 159, `4204`: 1), `KRAMER` (`1170`: 1, `1171`: 30), `CLAAS` (`407`: 2, `408`: 29), `ATLAS` (`119`: 6, `120`: 1); Delta has `SEAT` (`1869`: 60, `6362`: 24), `MG` (`1423`: 32, `6388`: 1).
  - Placeholder brand: `LIBMRQ = "-"` (5× in Parc, paired with `CODMRQ = "0"`).
- **Messy commercial model names (`TYPCOM`):**
  - Empty tags: **549/5,000** in Parc, **58/5,000** in Delta.
  - Placeholder garbage: `"*"` (76× Parc, 1× Delta), `"-"` (5× Delta), and `"*    *********"` (Parc).
  - Punctuation, comma decimals, multi-model lists, and symbols: `"3,8S"`, `"3,0CS"`, `"XJ-3,4"`, `"BMW2,5CS"`, `"CARGO,1-TON"`, `"KONA,KAUAI"`, `"TUCSON, IX35"`, `"TUCSON , IX35"`, `"\"C\""`, `"WILLY'S"`, `"CEE'D"`, `"UP!"`, `"#5"`, `"N°7"`, `"E:NY1"`.
  - Embedded double spaces: `"GLE 300  D 4MATIC COUPE"`, `"GLC 200  4MATIC"`, `"GLE 350  4MATIC"`, `"911 CARRERA  GTS"` (also in `TYPMOT`, `PVRVER`, `TYPUSI`).
- **Inconsistent bodywork casing & official typo (`LIBCAR`):**
  - Legacy vs. post-TRVIM labels mix casing and accents: Parc has 1,514 ALL CAPS (`"PLATEAU AVEC RIDELLES"`, `"CAISSE BACHEE"`), 144 mixed/title, 11 lowercase. Delta has 209 ALL CAPS (`"FOURGON VITRE"`, `"BA 03"`), 3,839 mixed/title (`"Voiture à hayon arrière"`, `"Coupé"`), 714 lowercase.
  - Misspelling inside official SNCA export: `"Carroserrie non définie"` (should be *Carrosserie*).
- **Mixed `EUNORM` conventions (Delta):**
  - Combines Arabic/Roman numerals, letter suffixes, plus signs, and non-Euro codes: `"EURO 6 AP"` (717), `"EURO 6 EB"` (667), `"AX"` (602 — EV/zero-emission/WLTP code), `"EURO VI E"` (83), `"EURO 5"` (47), `"EURO 5+"` (38), `"EURO 5 A"` (79), plus 985 empty.
- **Sentinel & missing-value inconsistencies:**
  - `COUL` mixes literal `"Non-spécifiée"` (916× Parc, 85× Delta) with empty `<COUL></COUL>` (45× Delta).
  - Unknown codes use `"ZZ"` in `CATEU` (1,411× Parc, 7× Delta) and `PAYPVN` (3× Parc, 2× Delta).
  - Numeric weights mix `"0"` and empty tags (e.g., Delta `H` sample sets `MMAENS`/`MMAATT`/`MMARSF`/`MMARAF` to `"0"`, whereas `T` sample leaves `MMAATT` empty).
- **Suspicious numeric & date edge cases:**
  - `PKW = "0.0"` on motorized vehicles: **157×** in Parc (e.g., `MC CORMICK D430`, `SOLEX`, `YAMAHA RD50M`, `HONDA XL50`) and **2×** in Delta (`KREIDLER K54/406`, `LINDE 1276`).
  - Historic date outlier: `DATCIRPRM = "18950317"` (year 1895) in Parc.
  - All non-empty dates across both 5,000-row samples matched `YYYYMMDD`, were valid calendar dates, and had zero chronological inversions (`DATCIR >= DATCIRPRM`, `DATCIR_GD >= DATCIRPRM`, `DATHORCIR >= DATCIR`).
- **Character encoding:** Clean UTF-8 across both samples (`0` `\uFFFD` replacement chars, `0` mojibake hits, `0` control chars). Valid French diacritics occur in `LIBCAR`, `COUL`, `LIBCRB`, `TYPCOM`, and `PVRNUM` (2× Parc).

---

## Streaming Benchmark

Executed via `npm run probe` (`tsx scripts/probe_xml.ts`, Node.js `v26.15.0` + `saxes` streaming directly over HTTP `fetch` with `TextDecoder('utf-8', { stream: true })`, aborting cleanly at record 5,000):

| Stream | Records Parsed | HTTP Streamed | Total Elapsed | Throughput (Total) | Parse-Only Time | Parse-Only Rate | Start RSS | Peak RSS | Peak Heap Used |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `Parc_Automobile_202612.xml` | `5,000` | `6.37 MB` (`6,676,480` B) | `392.3 ms` | `12,747 rows/s` | `349.6 ms` | `14,304 rows/s` | `81.91 MB` | `96.15 MB` | `20.39 MB` |
| `Operations_Delta_202611.xml` | `5,000` | `6.85 MB` (`7,185,277` B) | `563.6 ms` | `8,871 rows/s` | `459.0 ms` | `10,894 rows/s` | `97.33 MB` | `102.62 MB` | `21.27 MB` |

**Full-file projection:** At the observed `12.15–16.23 MB/s` HTTP+SAX streaming throughput, streaming the entire `850.33 MB` `Parc_Automobile_202612.xml` (~620k–670k records at `1.34–1.44 KB`/record) will take roughly **52–70 seconds** wall-clock (before DB writes) while holding flat memory (**~100 MB RSS / ~21 MB V8 heap**).
