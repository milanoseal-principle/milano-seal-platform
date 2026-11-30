// Canonical jurisdiction identity registry.
//
// One identity backbone for every country, observer state, territory and specially
// administered jurisdiction (ISO 3166-1, plus XK for Kosovo, which has no ISO assignment).
// It carries identity only: names, codes, region, UN status and the administering state.
// It does NOT assert legal requirements, document acceptance or service availability.
// Existing intelligence layers (DESTINATIONS, PUBLIC_COUNTRY_INTELLIGENCE, the compliance
// atlas, Hague/non-Hague lists) key into it; availability is derived conservatively below.
// Registry inclusion never makes a corridor bookable.

import { hagueCountries } from "@/lib/compliance/hagueCountries";
import { nonHagueCountries } from "@/lib/compliance/nonHagueCountries";
import { DESTINATIONS } from "@/data/destinations";

export type JurisdictionKind =
  | "un_member"
  | "un_observer"
  | "special_administrative_region"
  | "territory"
  | "separately_administered";

export type WorldRegion =
  | "north_america" | "central_america" | "south_america" | "caribbean" | "europe" | "africa"
  | "middle_east" | "central_asia" | "south_asia" | "east_asia" | "southeast_asia" | "oceania";

export interface JurisdictionIdentity {
  iso2: string;
  iso3: string;
  name: string;
  region: WorldRegion;
  kind: JurisdictionKind;
  /** ISO2 of the administering or associated state, for territories and SARs. */
  administeredBy?: string;
}

const R: Record<string, WorldRegion> = {
  na: "north_america", ca: "central_america", sa: "south_america", cb: "caribbean", eu: "europe", af: "africa",
  me: "middle_east", cs: "central_asia", sw: "south_asia", ea: "east_asia", se: "southeast_asia", oc: "oceania",
};

// iso2 iso3 region | name   (193 UN member states)
const UN_MEMBERS = `
AF AFG sw|Afghanistan
AL ALB eu|Albania
DZ DZA af|Algeria
AD AND eu|Andorra
AO AGO af|Angola
AG ATG cb|Antigua and Barbuda
AR ARG sa|Argentina
AM ARM cs|Armenia
AU AUS oc|Australia
AT AUT eu|Austria
AZ AZE cs|Azerbaijan
BS BHS cb|Bahamas
BH BHR me|Bahrain
BD BGD sw|Bangladesh
BB BRB cb|Barbados
BY BLR eu|Belarus
BE BEL eu|Belgium
BZ BLZ ca|Belize
BJ BEN af|Benin
BT BTN sw|Bhutan
BO BOL sa|Bolivia
BA BIH eu|Bosnia and Herzegovina
BW BWA af|Botswana
BR BRA sa|Brazil
BN BRN se|Brunei Darussalam
BG BGR eu|Bulgaria
BF BFA af|Burkina Faso
BI BDI af|Burundi
CV CPV af|Cabo Verde
KH KHM se|Cambodia
CM CMR af|Cameroon
CA CAN na|Canada
CF CAF af|Central African Republic
TD TCD af|Chad
CL CHL sa|Chile
CN CHN ea|China
CO COL sa|Colombia
KM COM af|Comoros
CG COG af|Congo
CD COD af|Democratic Republic of the Congo
CR CRI ca|Costa Rica
CI CIV af|Côte d'Ivoire
HR HRV eu|Croatia
CU CUB cb|Cuba
CY CYP eu|Cyprus
CZ CZE eu|Czechia
DK DNK eu|Denmark
DJ DJI af|Djibouti
DM DMA cb|Dominica
DO DOM cb|Dominican Republic
EC ECU sa|Ecuador
EG EGY me|Egypt
SV SLV ca|El Salvador
GQ GNQ af|Equatorial Guinea
ER ERI af|Eritrea
EE EST eu|Estonia
SZ SWZ af|Eswatini
ET ETH af|Ethiopia
FJ FJI oc|Fiji
FI FIN eu|Finland
FR FRA eu|France
GA GAB af|Gabon
GM GMB af|Gambia
GE GEO cs|Georgia
DE DEU eu|Germany
GH GHA af|Ghana
GR GRC eu|Greece
GD GRD cb|Grenada
GT GTM ca|Guatemala
GN GIN af|Guinea
GW GNB af|Guinea-Bissau
GY GUY sa|Guyana
HT HTI cb|Haiti
HN HND ca|Honduras
HU HUN eu|Hungary
IS ISL eu|Iceland
IN IND sw|India
ID IDN se|Indonesia
IR IRN me|Iran
IQ IRQ me|Iraq
IE IRL eu|Ireland
IL ISR me|Israel
IT ITA eu|Italy
JM JAM cb|Jamaica
JP JPN ea|Japan
JO JOR me|Jordan
KZ KAZ cs|Kazakhstan
KE KEN af|Kenya
KI KIR oc|Kiribati
KP PRK ea|Democratic People's Republic of Korea
KR KOR ea|Republic of Korea
KW KWT me|Kuwait
KG KGZ cs|Kyrgyzstan
LA LAO se|Lao People's Democratic Republic
LV LVA eu|Latvia
LB LBN me|Lebanon
LS LSO af|Lesotho
LR LBR af|Liberia
LY LBY af|Libya
LI LIE eu|Liechtenstein
LT LTU eu|Lithuania
LU LUX eu|Luxembourg
MG MDG af|Madagascar
MW MWI af|Malawi
MY MYS se|Malaysia
MV MDV sw|Maldives
ML MLI af|Mali
MT MLT eu|Malta
MH MHL oc|Marshall Islands
MR MRT af|Mauritania
MU MUS af|Mauritius
MX MEX na|Mexico
FM FSM oc|Micronesia
MD MDA eu|Moldova
MC MCO eu|Monaco
MN MNG ea|Mongolia
ME MNE eu|Montenegro
MA MAR af|Morocco
MZ MOZ af|Mozambique
MM MMR se|Myanmar
NA NAM af|Namibia
NR NRU oc|Nauru
NP NPL sw|Nepal
NL NLD eu|Netherlands
NZ NZL oc|New Zealand
NI NIC ca|Nicaragua
NE NER af|Niger
NG NGA af|Nigeria
MK MKD eu|North Macedonia
NO NOR eu|Norway
OM OMN me|Oman
PK PAK sw|Pakistan
PW PLW oc|Palau
PA PAN ca|Panama
PG PNG oc|Papua New Guinea
PY PRY sa|Paraguay
PE PER sa|Peru
PH PHL se|Philippines
PL POL eu|Poland
PT PRT eu|Portugal
QA QAT me|Qatar
RO ROU eu|Romania
RU RUS eu|Russian Federation
RW RWA af|Rwanda
KN KNA cb|Saint Kitts and Nevis
LC LCA cb|Saint Lucia
VC VCT cb|Saint Vincent and the Grenadines
WS WSM oc|Samoa
SM SMR eu|San Marino
ST STP af|Sao Tome and Principe
SA SAU me|Saudi Arabia
SN SEN af|Senegal
RS SRB eu|Serbia
SC SYC af|Seychelles
SL SLE af|Sierra Leone
SG SGP se|Singapore
SK SVK eu|Slovakia
SI SVN eu|Slovenia
SB SLB oc|Solomon Islands
SO SOM af|Somalia
ZA ZAF af|South Africa
SS SSD af|South Sudan
ES ESP eu|Spain
LK LKA sw|Sri Lanka
SD SDN af|Sudan
SR SUR sa|Suriname
SE SWE eu|Sweden
CH CHE eu|Switzerland
SY SYR me|Syrian Arab Republic
TJ TJK cs|Tajikistan
TZ TZA af|United Republic of Tanzania
TH THA se|Thailand
TL TLS se|Timor-Leste
TG TGO af|Togo
TO TON oc|Tonga
TT TTO cb|Trinidad and Tobago
TN TUN af|Tunisia
TR TUR me|Türkiye
TM TKM cs|Turkmenistan
TV TUV oc|Tuvalu
UG UGA af|Uganda
UA UKR eu|Ukraine
AE ARE me|United Arab Emirates
GB GBR eu|United Kingdom
US USA na|United States
UY URY sa|Uruguay
UZ UZB cs|Uzbekistan
VU VUT oc|Vanuatu
VE VEN sa|Venezuela
VN VNM se|Viet Nam
YE YEM me|Yemen
ZM ZMB af|Zambia
ZW ZWE af|Zimbabwe
`;

// iso2 iso3 region kind administeredBy | name
const OTHER = `
VA VAT eu un_observer -|Holy See
PS PSE me un_observer -|State of Palestine
HK HKG ea special_administrative_region CN|Hong Kong
MO MAC ea special_administrative_region CN|Macao
TW TWN ea separately_administered -|Taiwan
XK XKX eu separately_administered -|Kosovo
PR PRI cb territory US|Puerto Rico
GU GUM oc territory US|Guam
VI VIR cb territory US|United States Virgin Islands
AS ASM oc territory US|American Samoa
MP MNP oc territory US|Northern Mariana Islands
GI GIB eu territory GB|Gibraltar
BM BMU na territory GB|Bermuda
KY CYM cb territory GB|Cayman Islands
VG VGB cb territory GB|British Virgin Islands
AI AIA cb territory GB|Anguilla
MS MSR cb territory GB|Montserrat
TC TCA cb territory GB|Turks and Caicos Islands
FK FLK sa territory GB|Falkland Islands
SH SHN af territory GB|Saint Helena, Ascension and Tristan da Cunha
GG GGY eu territory GB|Guernsey
JE JEY eu territory GB|Jersey
IM IMN eu territory GB|Isle of Man
AW ABW cb territory NL|Aruba
CW CUW cb territory NL|Curaçao
SX SXM cb territory NL|Sint Maarten
BQ BES cb territory NL|Bonaire, Sint Eustatius and Saba
GL GRL na territory DK|Greenland
FO FRO eu territory DK|Faroe Islands
PF PYF oc territory FR|French Polynesia
NC NCL oc territory FR|New Caledonia
RE REU af territory FR|Réunion
GP GLP cb territory FR|Guadeloupe
MQ MTQ cb territory FR|Martinique
GF GUF sa territory FR|French Guiana
YT MYT af territory FR|Mayotte
PM SPM na territory FR|Saint Pierre and Miquelon
WF WLF oc territory FR|Wallis and Futuna
BL BLM cb territory FR|Saint Barthélemy
MF MAF cb territory FR|Saint Martin
AX ALA eu territory FI|Åland Islands
CK COK oc territory NZ|Cook Islands
NU NIU oc territory NZ|Niue
`;

function parse(): JurisdictionIdentity[] {
  const out: JurisdictionIdentity[] = [];
  for (const line of UN_MEMBERS.trim().split("\n")) {
    const [codes, name] = line.split("|");
    const [iso2, iso3, region] = codes.trim().split(/\s+/);
    out.push({ iso2, iso3, name: name.trim(), region: R[region], kind: "un_member" });
  }
  for (const line of OTHER.trim().split("\n")) {
    const [codes, name] = line.split("|");
    const [iso2, iso3, region, kind, by] = codes.trim().split(/\s+/);
    out.push({ iso2, iso3, name: name.trim(), region: R[region], kind: kind as JurisdictionKind, ...(by !== "-" ? { administeredBy: by } : {}) });
  }
  return out;
}

export const JURISDICTIONS: readonly JurisdictionIdentity[] = Object.freeze(parse());

export type ServiceAvailability =
  | "operational_verified"
  | "operational_partner_coordinated"
  | "manual_review_required"
  | "requirements_unverified"
  | "temporarily_unavailable"
  | "restricted"
  | "unsupported";

export type HagueStatus = "member" | "non_member_reviewed" | "unverified";

/**
 * Jurisdictions under comprehensive U.S. sanctions programs. Classified restricted so that no
 * corridor is offered until compliance screening; this is a conservative block, not a legal
 * conclusion, and must be re-verified against current official sanctions sources.
 */
const SANCTIONS_SCREENING_REQUIRED = new Set(["CU", "IR", "KP", "SY"]);

const slug = (value: string) => value.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Common-name aliases used by the existing intelligence layers.
const ALIASES: Record<string, string> = {
  "south-korea": "KR", "north-korea": "KP", "russia": "RU", "vietnam": "VN", "turkey": "TR", "iran": "IR",
  "syria": "SY", "laos": "LA", "czech-republic": "CZ", "ivory-coast": "CI", "cote-d-ivoire": "CI",
  "uk": "GB", "united-kingdom": "GB", "usa": "US", "united-states": "US", "tanzania": "TZ", "bolivia": "BO",
  "venezuela": "VE", "moldova": "MD", "micronesia": "FM", "brunei": "BN", "cape-verde": "CV", "swaziland": "SZ",
  "macedonia": "MK", "palestine": "PS", "vatican": "VA", "vatican-city": "VA", "holy-see": "VA", "macau": "MO",
  "dr-congo": "CD", "drc": "CD", "democratic-republic-of-congo": "CD", "republic-of-the-congo": "CG",
  "east-timor": "TL", "burma": "MM", "the-bahamas": "BS", "the-gambia": "GM", "uae": "AE", "curacao": "CW",
  "korea": "KR", "taiwan": "TW", "hong-kong": "HK", "saint-vincent": "VC", "bosnia-herz": "BA",
};

const BY_ISO2 = new Map(JURISDICTIONS.map(j => [j.iso2, j]));
const BY_SLUG = new Map<string, JurisdictionIdentity>();
for (const j of JURISDICTIONS) BY_SLUG.set(slug(j.name), j);
for (const [alias, iso2] of Object.entries(ALIASES)) { const j = BY_ISO2.get(iso2); if (j) BY_SLUG.set(alias, j); }

/** Resolves a name, slug, alias, ISO2 or ISO3 to the canonical jurisdiction, or null. */
export function resolveJurisdiction(input: string | null | undefined): JurisdictionIdentity | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (upper.length === 2 && BY_ISO2.has(upper)) return BY_ISO2.get(upper)!;
  if (upper.length === 3) { const hit = JURISDICTIONS.find(j => j.iso3 === upper); if (hit) return hit; }
  return BY_SLUG.get(slug(raw)) ?? null;
}

const HAGUE = new Set(hagueCountries.map(c => c.iso2.toUpperCase()));
const NON_HAGUE = new Set(nonHagueCountries.map(c => c.iso2.toUpperCase()));
const INTELLIGENCE = new Map<string, string>();
for (const d of DESTINATIONS) { const j = resolveJurisdiction(d.slug) ?? resolveJurisdiction(d.name); if (j) INTELLIGENCE.set(j.iso2, d.slug); }

export interface JurisdictionClassification extends JurisdictionIdentity {
  hague: HagueStatus;
  /** Slug of the existing destination intelligence record, when one exists. */
  intelligenceSlug: string | null;
  availability: ServiceAvailability;
  /** Never true from the registry alone; bookability requires governed review and commercial approval. */
  bookable: false;
  reviewReasons: string[];
}

/**
 * Conservative classification. No jurisdiction is operational from registry data alone:
 * destinations with existing intelligence still require governed route review (matching the
 * canonical quote route intelligence), sanctioned jurisdictions are restricted, and every other
 * jurisdiction has unverified requirements.
 */
export function classifyJurisdiction(j: JurisdictionIdentity): JurisdictionClassification {
  const hague: HagueStatus = HAGUE.has(j.iso2) ? "member" : NON_HAGUE.has(j.iso2) ? "non_member_reviewed" : "unverified";
  const intelligenceSlug = INTELLIGENCE.get(j.iso2) ?? null;
  const reviewReasons: string[] = [];
  let availability: ServiceAvailability;
  if (SANCTIONS_SCREENING_REQUIRED.has(j.iso2)) {
    availability = "restricted";
    reviewReasons.push("SANCTIONS_SCREENING_REQUIRED");
  } else if (intelligenceSlug) {
    availability = "manual_review_required";
    reviewReasons.push("ROUTE_REVIEW_REQUIRED");
  } else {
    availability = "requirements_unverified";
    reviewReasons.push("REQUIREMENTS_UNVERIFIED");
  }
  if (hague === "unverified") reviewReasons.push("AUTHENTICATION_ROUTE_UNVERIFIED");
  return { ...j, hague, intelligenceSlug, availability, bookable: false, reviewReasons };
}

export const CLASSIFIED_JURISDICTIONS: readonly JurisdictionClassification[] = Object.freeze(JURISDICTIONS.map(classifyJurisdiction));

/** Directory search across names, codes and aliases (accent- and case-insensitive). */
export function searchJurisdictions(query: string, limit = 20): JurisdictionClassification[] {
  const q = slug(query);
  if (!q) return [];
  const exact = resolveJurisdiction(query);
  const aliasMatches = new Set(Object.entries(ALIASES)
    .filter(([alias]) => alias.includes(q)).map(([, iso2]) => iso2));
  const matches = CLASSIFIED_JURISDICTIONS.filter(j => slug(j.name).includes(q) ||
    j.iso2.toLowerCase() === q || j.iso3.toLowerCase() === q || aliasMatches.has(j.iso2));
  const ordered = exact ? [classifyJurisdiction(exact), ...matches.filter(j => j.iso2 !== exact.iso2)] : matches;
  return ordered.slice(0, limit);
}
