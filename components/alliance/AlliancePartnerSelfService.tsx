"use client";

import { useCallback, useEffect, useId, useState } from "react";

// Partner self-service on the bound operator profile. Contact fields go through the governed
// PATCH (partner_update_profile, immutable change log); territory, commission and verification
// are shown read-only because only administrators may change them. Performance figures come from
// persisted assignment records and are labelled ACTUAL or UNKNOWN; nothing is estimated.

type Profile = {
  firm_name: string | null;
  phone: string | null;
  city: string | null;
  region: string | null;
  state: string | null;
  secondary_states: string[] | null;
  onboarding_status: string;
  notary_commission_expires: string | null;
};
type Figure = { value: number | null; status: "ACTUAL" | "UNKNOWN"; basis: string };
type Performance = Record<string, Figure>;

const CONTACT_FIELDS = [
  ["firm_name", "Firm / organization"],
  ["phone", "Phone"],
  ["city", "City"],
  ["region", "Region"],
] as const;

const PERFORMANCE_ROWS: Array<[string, string, (v: number) => string]> = [
  ["assignments_total", "Assignments", String],
  ["active", "Active", String],
  ["completed", "Completed", String],
  ["declined", "Declined", String],
  ["completion_rate", "Completion rate", (v) => `${Math.round(v * 100)}%`],
  ["median_completion_hours", "Median completion", (v) => `${v} h`],
  ["evidence_submissions", "Evidence submissions", String],
  ["corrections_requested", "Corrections requested", String],
  ["escalations", "Escalations", String],
];

const card = { padding: "24px", background: "#0d0d0d", border: "1px solid rgba(198,166,91,0.14)", borderRadius: 8 } as const;
const eyebrow = { fontSize: 11, fontFamily: "monospace", letterSpacing: "0.15em", textTransform: "uppercase", color: "#A8A29A", marginBottom: 16 } as const;
const inputStyle = { width: "100%", padding: "8px 10px", background: "#111", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 6, color: "#F6F1E6", fontSize: 14 } as const;

export function AlliancePartnerSelfService() {
  const formId = useId();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [performance, setPerformance] = useState<Performance | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [profileResponse, performanceResponse] = await Promise.all([
        fetch("/api/alliance/me/profile", { cache: "no-store" }),
        fetch("/api/alliance/me/performance", { cache: "no-store" }),
      ]);
      if (!profileResponse.ok) throw new Error();
      const { profile: loaded } = (await profileResponse.json()) as { profile: Profile };
      setProfile(loaded);
      setDraft(Object.fromEntries(CONTACT_FIELDS.map(([key]) => [key, loaded[key] ?? ""])));
      setPerformance(performanceResponse.ok ? ((await performanceResponse.json()) as { performance: Performance }).performance : null);
      setState("ready");
    } catch {
      setState("unavailable");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!profile) return;
    const changes = Object.fromEntries(
      CONTACT_FIELDS.filter(([key]) => (draft[key] ?? "").trim() !== (profile[key] ?? "")).map(([key]) => [key, draft[key].trim() || null]),
    );
    if (Object.keys(changes).length === 0) return setNotice({ tone: "success", text: "No changes to save." });
    setSaving(true);
    setNotice(null);
    try {
      const response = await fetch("/api/alliance/me/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(changes),
      });
      if (!response.ok) throw new Error();
      setNotice({ tone: "success", text: "Contact details saved." });
      await load();
    } catch {
      setNotice({ tone: "error", text: "Contact details could not be saved. Nothing was changed; try again." });
    } finally {
      setSaving(false);
    }
  }

  if (state === "loading") return <p role="status" style={{ color: "#A8A29A", fontSize: 13 }}>Loading partner details…</p>;
  if (state === "unavailable" || !profile) {
    return (
      <div role="alert" style={{ ...card, color: "#F6F1E6", fontSize: 14 }}>
        Your bound Alliance profile could not be loaded. If your account was recently approved, contact operations to complete binding.
      </div>
    );
  }

  const coverage = [profile.state, ...(profile.secondary_states ?? [])].filter(Boolean).join(", ") || "Not recorded";
  const commission = profile.notary_commission_expires
    ? `Expires ${new Date(profile.notary_commission_expires).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}`
    : "Not verified";

  return (
    <>
      <section aria-label="Contact details" style={card}>
        <div style={eyebrow}>Contact details</div>
        <form id={formId} onSubmit={save} style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))" }}>
          {CONTACT_FIELDS.map(([key, label]) => (
            <label key={key} style={{ display: "grid", gap: 6, fontSize: 12, color: "#A8A29A" }}>
              {label}
              <input
                name={key}
                value={draft[key] ?? ""}
                onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))}
                maxLength={key === "phone" ? 40 : 200}
                autoComplete={key === "phone" ? "tel" : key === "city" ? "address-level2" : key === "region" ? "address-level1" : "organization"}
                style={inputStyle}
              />
            </label>
          ))}
          <div style={{ gridColumn: "1 / -1", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <button type="submit" disabled={saving} className="ap-btn primary">
              {saving ? "Saving…" : "Save contact details"}
            </button>
            <span aria-live="polite" role={notice?.tone === "error" ? "alert" : "status"} style={{ fontSize: 13, color: notice?.tone === "error" ? "#f87171" : "#86efac" }}>
              {notice?.text}
            </span>
          </div>
        </form>
      </section>

      <section aria-label="Coverage and credentials" style={card}>
        <div style={eyebrow}>Coverage &amp; credentials</div>
        <dl style={{ display: "grid", gap: 10, fontSize: 14, color: "#F6F1E6" }}>
          <div><dt style={{ color: "#A8A29A", fontSize: 12 }}>Licensed territory</dt><dd>{coverage}</dd></div>
          <div><dt style={{ color: "#A8A29A", fontSize: 12 }}>Notary commission</dt><dd>{commission}</dd></div>
          <div><dt style={{ color: "#A8A29A", fontSize: 12 }}>Standing</dt><dd>{profile.onboarding_status.replace(/_/g, " ")}</dd></div>
        </dl>
        <p style={{ marginTop: 12, fontSize: 12, color: "#A8A29A" }}>
          Territory, commission and verification are maintained by Milano Seal operations after document review.
        </p>
      </section>

      <section aria-label="Assignment performance" style={card}>
        <div style={eyebrow}>Assignment performance</div>
        {performance ? (
          <dl style={{ display: "grid", gap: 12, gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", fontSize: 14, color: "#F6F1E6" }}>
            {PERFORMANCE_ROWS.map(([key, label, format]) => {
              const figure = performance[key];
              return (
                <div key={key} title={figure?.basis}>
                  <dt style={{ color: "#A8A29A", fontSize: 12 }}>{label}</dt>
                  <dd>{figure && figure.status === "ACTUAL" && figure.value !== null ? format(figure.value) : "Unknown"}</dd>
                </div>
              );
            })}
          </dl>
        ) : (
          <p style={{ fontSize: 13, color: "#A8A29A" }}>Performance records are unavailable right now.</p>
        )}
        <p style={{ marginTop: 12, fontSize: 12, color: "#A8A29A" }}>Computed from your recorded assignments only. Figures without a recorded basis show as Unknown.</p>
      </section>
    </>
  );
}
