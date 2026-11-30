"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle,
  FileText,
  Landmark,
  Languages,
  PackageCheck,
  Route,
  Users,
} from "lucide-react";
import { CLASSIFIED_JURISDICTIONS, searchJurisdictions, type WorldRegion } from "@/lib/jurisdictions/registry";
import { DESTINATIONS, type Destination } from "@/data/destinations";
import { buildDestinationIntelligence } from "@/components/landing/destination-intelligence-card";
import { getPublicCountryExecutionIntelligence } from "@/data/public-country-intelligence";

const FEATURED_SLUGS = [
  "italy",
  "spain",
  "germany",
  "portugal",
  "uae",
  "mexico",
  "brazil",
  "greece",
  "france",
  "united-kingdom",
  "australia",
  "canada",
] as const;

const featured = FEATURED_SLUGS.map(slug => DESTINATIONS.find(destination => destination.slug === slug))
  .filter((destination): destination is Destination => Boolean(destination));
const regions = [...new Set(CLASSIFIED_JURISDICTIONS.map(j => j.region))].sort();

function routeSignals(destination: Destination) {
  const governed = getPublicCountryExecutionIntelligence(
    destination.slug,
    destination.name,
  );
  const flags = new Set(governed.publicFlags);
  return [
    {
      label: "Translation review",
      Icon: Languages,
      active: flags.has("Translation Review"),
    },
    {
      label: "Signer review",
      Icon: Users,
      active: true,
    },
    {
      label:
        governed.routeType === "hague_apostille"
          ? "Apostille review"
          : governed.routeType === "authority_review"
            ? "Authority review"
            : "Authentication review",
      Icon: Landmark,
      active: true,
    },
    {
      label: "Custody / release",
      Icon: PackageCheck,
      active:
        flags.has("Courier Release") || flags.has("Custody Release"),
    },
  ];
}

function CountryDirectoryDossier({ country }: { country: Destination }) {
  const intelligence = buildDestinationIntelligence(country);
  const compliance = getPublicCountryExecutionIntelligence(
    country.slug,
    country.name,
  );
  const signals = routeSignals(country);
  const routeSteps = compliance.publicExecutionPath.slice(0, 4);
  const apostilleRoute =
    compliance.routeType === "hague_apostille" &&
    !compliance.verificationRequired;
  const matterTypes = Array.from(
    new Set(
      country.note
        .split("·")
        .map((item) => item.trim())
        .filter(Boolean)
        .concat(country.commonDocuments),
    ),
  ).slice(0, 4);

  const intakeHref = `/intake?destination=${encodeURIComponent(country.slug)}&country=${encodeURIComponent(country.name)}`;

  return (
    <article
      data-critical-card=""
      className={`group relative flex h-full flex-col rounded-2xl border bg-[#0B0B0D] p-5 transition-[transform,border-color,box-shadow] duration-300 hover:-translate-y-1 motion-reduce:transform-none ${
        apostilleRoute
          ? "border-white/[0.08] hover:border-emerald-500/25 hover:shadow-[0_24px_70px_rgba(0,0,0,0.45),inset_0_0_36px_rgba(16,185,129,0.025)]"
          : "border-amber-500/15 hover:border-amber-500/32 hover:shadow-[0_24px_70px_rgba(0,0,0,0.48),inset_0_0_36px_rgba(245,158,11,0.035)]"
      }`}
      aria-label={`${country.name} execution dossier`}
    >
      <div
        className={`pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent to-transparent ${
          apostilleRoute ? "via-emerald-400/50" : "via-amber-400/55"
        }`}
      />

      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="text-3xl" aria-hidden="true">
            {country.flag}
          </span>
          <div className="min-w-0">
            <p className="font-mono text-[8px] uppercase tracking-[0.2em] text-[var(--ms-gold)]/48">
              Jurisdiction dossier
            </p>
            <h3 className="mt-1 font-serif text-2xl leading-tight text-white">
              {country.name}
            </h3>
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full border px-2.5 py-1 font-mono text-[7px] uppercase tracking-[0.12em] ${
            apostilleRoute
              ? "border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-300/85"
              : "border-amber-500/25 bg-amber-500/[0.07] text-amber-300/90"
          }`}
        >
          {apostilleRoute ? "Hague route" : "Auth review"}
        </span>
      </div>

      <div className="mt-4 rounded-xl border border-white/[0.06] bg-white/[0.018] p-3.5">
        <div className="flex items-center gap-2">
          <Route className="h-3.5 w-3.5 text-[var(--ms-gold)]" />
          <span className="font-mono text-[8px] uppercase tracking-[0.14em] text-[var(--ms-gold)]/70">
            Controlling route
          </span>
        </div>
        <p className="mt-2 text-sm font-medium leading-5 text-white/82">
          {intelligence.routeLabel}
        </p>
        <p className="mt-1 text-[11px] leading-5 text-white/42">
          {compliance.authoritySummary}
        </p>
      </div>

      <div className="mt-4">
        <div className="flex items-center gap-2">
          <FileText className="h-3.5 w-3.5 text-[var(--ms-gold)]/75" />
          <span className="font-mono text-[8px] uppercase tracking-[0.14em] text-white/38">
            Common matters
          </span>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {matterTypes.map((item) => (
            <span
              key={item}
              className="rounded-full border border-white/[0.07] bg-white/[0.018] px-2.5 py-1 text-[9px] text-white/56"
            >
              {item}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-4">
        <p className="font-mono text-[8px] uppercase tracking-[0.14em] text-white/38">
          Route checkpoints
        </p>
        <div className="mt-2 space-y-1.5">
          {routeSteps.map((step, index) => (
            <div
              key={`${country.slug}-${step}`}
              className="flex items-start gap-2 rounded-lg border border-white/[0.05] bg-black/20 px-3 py-2"
            >
              <span className="mt-0.5 font-mono text-[8px] text-[var(--ms-gold)]/60">
                {String(index + 1).padStart(2, "0")}
              </span>
              <span className="text-[10px] leading-4 text-white/52">{step}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-4 grid grid-cols-4 gap-1.5">
        {signals.map(({ label, Icon, active }) => (
          <div
            key={label}
            className={`rounded-lg border p-2 text-center ${
              active
                ? "border-[var(--ms-gold)]/14 bg-[var(--ms-gold)]/[0.025]"
                : "border-white/[0.045] bg-white/[0.01]"
            }`}
          >
            <Icon
              className={`mx-auto h-3.5 w-3.5 ${
                active ? "text-[var(--ms-gold)]/75" : "text-white/18"
              }`}
            />
            <p className={`mt-1 text-[7px] leading-3 ${active ? "text-white/48" : "text-white/24"}`}>
              {label}
            </p>
          </div>
        ))}
      </div>

      <div className="mt-4 border-t border-white/[0.055] pt-3">
        <p className="font-mono text-[8px] uppercase tracking-[0.13em] text-[var(--ms-gold)]/45">
          Compliance gate
        </p>
        <p className="mt-1 line-clamp-3 text-[9px] leading-4 text-white/36">
          {compliance.complianceBoundary}
        </p>
      </div>

      <div className="mt-auto grid grid-cols-2 gap-2 pt-5">
        <Link
          href={intakeHref}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--ms-gold)] px-3 py-2.5 font-mono text-[8px] font-bold uppercase tracking-[0.1em] text-[#050507] transition-colors hover:bg-[#D4B76A]"
        >
          Begin Intake
          <ArrowRight className="h-3 w-3" />
        </Link>
        <Link
          href={`/countries/${country.slug}`}
          className="inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--ms-gold)]/20 px-3 py-2.5 text-center font-mono text-[8px] uppercase tracking-[0.1em] text-[var(--ms-gold)]/72 transition-colors hover:border-[var(--ms-gold)]/45 hover:text-[var(--ms-gold)]"
        >
          Full Requirements
        </Link>
      </div>
    </article>
  );
}

export function CountriesDirectoryInteractive() {
  const [query, setQuery] = useState("");
  const [region, setRegion] = useState<WorldRegion | "">("");
  const [status, setStatus] = useState("");
  const jurisdictions = useMemo(() => {
    const source = query.trim() ? searchJurisdictions(query, CLASSIFIED_JURISDICTIONS.length) : CLASSIFIED_JURISDICTIONS;
    return source.filter(j => (!region || j.region === region) &&
      (!status || j.hague === status || j.availability === status || j.kind === status));
  }, [query, region, status]);

  return (
    <>
      <section className="mx-auto max-w-6xl px-4 py-6 sm:px-6" aria-labelledby="destination-directory">
        <h2 id="destination-directory" className="font-serif text-3xl text-white">Find a jurisdiction</h2>
        <div className="my-4 grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-sm text-white/80">Country, territory or ISO code
            <input type="search" value={query} onChange={event => setQuery(event.target.value)} className="min-h-11 rounded border border-white/25 bg-black px-3 text-white" />
          </label>
          <label className="grid gap-1 text-sm text-white/80">Region
            <select value={region} onChange={event => setRegion(event.target.value as WorldRegion | "")} className="min-h-11 rounded border border-white/25 bg-black px-3 text-white">
              <option value="">All regions</option>
              {regions.map(value => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm text-white/80">Classification
            <select value={status} onChange={event => setStatus(event.target.value)} className="min-h-11 rounded border border-white/25 bg-black px-3 text-white">
              <option value="">All classifications</option>
              <option value="member">Reviewed Hague</option>
              <option value="non_member_reviewed">Reviewed non-Hague</option>
              <option value="unverified">Authentication unverified</option>
              <option value="restricted">Restricted</option>
            </select>
          </label>
        </div>
        <p role="status" className="mb-3 text-sm text-white/65">{jurisdictions.length} jurisdictions</p>
        <ul className="grid max-h-[32rem] gap-3 overflow-auto sm:grid-cols-2 lg:grid-cols-3">
          {jurisdictions.map(j => <li key={j.iso2} className="rounded-lg border border-white/15 p-3">
            <h3 className="font-medium text-white">{j.name} <span className="text-xs text-white/65">{j.iso2} · {j.iso3}</span></h3>
            <p className="text-xs text-white/65">{j.kind.replaceAll("_", " ")} · {j.hague === "member" ? "Reviewed Hague" : j.hague === "non_member_reviewed" ? "Reviewed non-Hague" : "Authentication unverified"}</p>
            <p className="text-xs text-white/65">{j.availability === "restricted" ? "Restricted · screening required" : j.availability === "requirements_unverified" ? "Requirements unverified · manual review" : "Matter-specific review required"}</p>
            <Link href={`/intake?country=${encodeURIComponent(j.iso2)}`} className="inline-flex min-h-11 items-center text-sm text-[#E2C979] underline">Request review for {j.name}</Link>
          </li>)}
        </ul>
      </section>
      <section className="mx-auto max-w-6xl px-4 py-8 sm:px-6" aria-labelledby="featured-corridors">
        <h2 id="featured-corridors" className="mb-4 font-serif text-3xl text-white">Featured corridors</h2>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {featured.map(country => <CountryDirectoryDossier key={country.slug} country={country} />)}
        </div>
      </section>
    </>
  );
}
