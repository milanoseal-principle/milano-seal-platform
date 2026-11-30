import assert from "node:assert/strict";
import test from "node:test";

import { CLASSIFIED_JURISDICTIONS, JURISDICTIONS, resolveJurisdiction, searchJurisdictions } from "@/lib/jurisdictions/registry";
import { hagueCountries } from "@/lib/compliance/hagueCountries";
import { nonHagueCountries } from "@/lib/compliance/nonHagueCountries";
import { DESTINATIONS } from "@/data/destinations";
import { usApostilleAuthorities } from "@/lib/compliance/usApostilleAuthorities";

test("registry covers all 193 UN member states and both observer states", () => {
  assert.equal(JURISDICTIONS.filter(j => j.kind === "un_member").length, 193);
  assert.deepEqual(JURISDICTIONS.filter(j => j.kind === "un_observer").map(j => j.iso2).sort(), ["PS", "VA"]);
});

test("identifiers are unique and well-formed; every region is used", () => {
  assert.equal(new Set(JURISDICTIONS.map(j => j.iso2)).size, JURISDICTIONS.length);
  assert.equal(new Set(JURISDICTIONS.map(j => j.iso3)).size, JURISDICTIONS.length);
  for (const j of JURISDICTIONS) {
    assert.match(j.iso2, /^[A-Z]{2}$/, j.name);
    assert.match(j.iso3, /^[A-Z]{3}$/, j.name);
    assert.ok(j.region, `${j.name} region`);
    if (j.kind === "territory" || j.kind === "special_administrative_region") assert.ok(j.administeredBy && resolveJurisdiction(j.administeredBy), j.name);
  }
  assert.equal(new Set(JURISDICTIONS.map(j => j.region)).size, 12);
});

test("every existing Hague, non-Hague and destination record resolves into the one registry", () => {
  const missing = [
    ...hagueCountries.filter(c => !resolveJurisdiction(c.iso2)).map(c => `hague:${c.iso2}`),
    ...nonHagueCountries.filter(c => !resolveJurisdiction(c.iso2)).map(c => `non-hague:${c.iso2}`),
    ...DESTINATIONS.filter(d => !resolveJurisdiction(d.slug) && !resolveJurisdiction(d.name)).map(d => `destination:${d.slug}`),
  ];
  assert.deepEqual(missing, []);
  const overlap = hagueCountries.filter(c => nonHagueCountries.some(n => n.iso2 === c.iso2));
  assert.deepEqual(overlap, [], "no jurisdiction is both Hague and non-Hague");
});

test("registry inclusion never makes a corridor bookable or operational", () => {
  assert.ok(CLASSIFIED_JURISDICTIONS.every(j => j.bookable === false));
  assert.equal(CLASSIFIED_JURISDICTIONS.filter(j => j.availability.startsWith("operational")).length, 0);
  for (const iso2 of ["CU", "IR", "KP", "SY"]) assert.equal(resolveJurisdiction(iso2)!.iso2 && CLASSIFIED_JURISDICTIONS.find(j => j.iso2 === iso2)!.availability, "restricted");
  const italy = CLASSIFIED_JURISDICTIONS.find(j => j.iso2 === "IT")!;
  assert.deepEqual([italy.hague, italy.availability, italy.intelligenceSlug], ["member", "manual_review_required", "italy"]);
  const unverified = CLASSIFIED_JURISDICTIONS.filter(j => !j.intelligenceSlug && j.availability !== "restricted");
  assert.ok(unverified.length > 0 && unverified.every(j => j.availability === "requirements_unverified" && j.reviewReasons.includes("REQUIREMENTS_UNVERIFIED")));
});

test("U.S. coverage: 50 states and D.C. have competent authorities; territories are in the registry", () => {
  const codes = new Set(usApostilleAuthorities.map(a => a.iso2));
  assert.equal(codes.size, 51);
  assert.ok(codes.has("DC"));
  for (const t of ["PR", "GU", "VI", "AS", "MP"]) assert.equal(resolveJurisdiction(t)?.administeredBy, "US", t);
});

test("directory search resolves names, aliases and codes, accent- and case-insensitively", () => {
  assert.equal(searchJurisdictions("Côte")[0]?.iso2, "CI");
  assert.equal(searchJurisdictions("ivory coast")[0]?.iso2, "CI");
  assert.equal(searchJurisdictions("ita")[0]?.iso2, "IT");
  assert.equal(searchJurisdictions("DEU")[0]?.iso2, "DE");
  assert.equal(resolveJurisdiction("Republic of Korea")?.iso2, "KR");
  assert.equal(resolveJurisdiction("nowhere-land"), null);
});

test("quote route intelligence holds restricted destinations explicitly and keeps Italy under review", async () => {
  const { projectQuoteRouteIntelligence } = await import("@/lib/pricing/destinationDocumentQuoteIntelligence");
  for (const country of ["Cuba", "Iran", "Syria", "North Korea"]) {
    const route = projectQuoteRouteIntelligence({ destination_country: country, origin_state: "Florida", document_type: "Power of Attorney" });
    assert.ok(route.reviewRequired && route.reviewCodes.includes("ROUTE_DESTINATION_RESTRICTED"), country);
  }
  const italy = projectQuoteRouteIntelligence({ destination_country: "Italy", origin_state: "Florida", document_type: "Power of Attorney" });
  assert.ok(!italy.reviewCodes.includes("ROUTE_DESTINATION_RESTRICTED"));
  assert.ok(!italy.reviewCodes.includes("ROUTE_DESTINATION_NOT_IN_REGISTRY"));
});
