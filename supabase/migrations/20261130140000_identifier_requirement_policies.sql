-- Global identifier requirements authority (forward-only).
--
-- Whether a Matter needs a country-specific identifier (for example an Italian codice
-- fiscale) depends on the destination, receiving authority, document family, transaction,
-- intended use and applicant, not on the destination alone. This adds a versioned,
-- source-backed, approval-governed policy table and a pure evaluator.
--
-- PRODUCTION BEHAVIOR IS UNCHANGED: record_document_release keeps its existing codice
-- fiscale gate. Wiring this evaluator into release requires separate approval. The evaluator
-- is fail-safe: UNKNOWN, REVIEW_REQUIRED and any unapproved policy resolve to governed
-- review; only an APPROVED NOT_REQUIRED policy removes an identifier gate.
--
-- Requirement to apostille, to translate, to submit to an authority, to hold an identifier,
-- and Milano Seal's internal release policy are distinct; this table models only the
-- identifier requirement.

begin;

create table if not exists public.identifier_requirement_policies (
  id                   uuid        primary key default gen_random_uuid(),
  policy_key           text        not null,
  policy_version       integer     not null default 1 check (policy_version >= 1),
  destination_iso2     text        not null check (destination_iso2 ~ '^[A-Z]{2}$'),
  identifier_type      text        not null check (identifier_type ~ '^[a-z][a-z0-9_]{1,60}$'),
  origin_jurisdiction  text,
  receiving_authority  text,
  document_family      text,
  transaction_type     text,
  intended_use         text,
  applicant_class      text,
  classification       text        not null check (classification in
                         ('REQUIRED', 'CONDITIONALLY_REQUIRED', 'NOT_REQUIRED', 'UNKNOWN', 'REVIEW_REQUIRED')),
  condition_note       text        check (condition_note is null or length(condition_note) <= 1000),
  source_url           text        check (source_url is null or source_url ~ '^https://'),
  source_title         text,
  source_note          text,
  verified_at          date,
  verified_by          text,
  approval_status      text        not null default 'proposed' check (approval_status in ('proposed', 'approved', 'retired')),
  approved_by          text,
  approved_at          timestamptz,
  effective_from       date,
  created_at           timestamptz not null default now(),
  unique (policy_key, policy_version),
  -- A source is mandatory for any affirmative classification.
  constraint identifier_policy_source_required check (
    classification in ('UNKNOWN', 'REVIEW_REQUIRED') or source_url is not null),
  -- Approval needs an approver, a timestamp and a verification date.
  constraint identifier_policy_approval_complete check (
    approval_status <> 'approved' or (approved_by is not null and approved_at is not null and verified_at is not null))
  -- NOT_REQUIRED takes effect only from an approved policy; that is enforced by
  -- evaluate_identifier_requirement (an unapproved policy always resolves to review).
);
create index if not exists identifier_requirement_policies_lookup
  on public.identifier_requirement_policies (destination_iso2, identifier_type, approval_status);
alter table public.identifier_requirement_policies enable row level security;
revoke all on public.identifier_requirement_policies from public, anon, authenticated;
grant all on public.identifier_requirement_policies to service_role;

-- Most specific matching policy wins; a NULL dimension matches anything, a set dimension must
-- equal the Matter's value (case-insensitive). Returns the decision and its provenance.
create or replace function public.evaluate_identifier_requirement(
  p_destination_iso2 text, p_identifier_type text,
  p_document_family text default null, p_transaction_type text default null,
  p_receiving_authority text default null, p_intended_use text default null,
  p_applicant_class text default null, p_origin_jurisdiction text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  best public.identifier_requirement_policies%rowtype;
  effective text;
  release_effect text;
  reasons text[] := array[]::text[];
begin
  if p_destination_iso2 is null or p_destination_iso2 !~ '^[A-Z]{2}$' or p_identifier_type is null then
    raise exception 'IDENTIFIER_REQUIREMENT_INPUT_INVALID';
  end if;
  select * into best from public.identifier_requirement_policies p
  where p.destination_iso2 = p_destination_iso2 and p.identifier_type = p_identifier_type
    and p.approval_status <> 'retired'
    and (p.document_family is null or lower(p.document_family) = lower(coalesce(p_document_family, '')))
    and (p.transaction_type is null or lower(p.transaction_type) = lower(coalesce(p_transaction_type, '')))
    and (p.receiving_authority is null or lower(p.receiving_authority) = lower(coalesce(p_receiving_authority, '')))
    and (p.intended_use is null or lower(p.intended_use) = lower(coalesce(p_intended_use, '')))
    and (p.applicant_class is null or lower(p.applicant_class) = lower(coalesce(p_applicant_class, '')))
    and (p.origin_jurisdiction is null or lower(p.origin_jurisdiction) = lower(coalesce(p_origin_jurisdiction, '')))
  order by
    (p.document_family is not null)::int + (p.transaction_type is not null)::int + (p.receiving_authority is not null)::int
      + (p.intended_use is not null)::int + (p.applicant_class is not null)::int + (p.origin_jurisdiction is not null)::int desc,
    (p.approval_status = 'approved') desc, p.policy_version desc, p.created_at desc
  limit 1;

  if not found then
    effective := 'UNKNOWN';
    reasons := array_append(reasons, 'NO_APPLICABLE_POLICY');
  elsif best.approval_status <> 'approved' then
    effective := 'REVIEW_REQUIRED';
    reasons := array_append(reasons, 'POLICY_NOT_APPROVED');
  else
    effective := best.classification;
  end if;

  release_effect := case
    when effective in ('REQUIRED', 'CONDITIONALLY_REQUIRED') then 'BLOCK_UNTIL_IDENTIFIER_VERIFIED'
    when effective = 'NOT_REQUIRED' then 'NO_IDENTIFIER_GATE'
    else 'GOVERNED_REVIEW'
  end;

  return jsonb_build_object(
    'destination_iso2', p_destination_iso2, 'identifier_type', p_identifier_type,
    'classification', effective, 'release_effect', release_effect, 'reasons', to_jsonb(reasons),
    'policy_id', best.id, 'policy_key', best.policy_key, 'policy_version', best.policy_version,
    'policy_classification', best.classification, 'approval_status', best.approval_status,
    'source_url', best.source_url, 'verified_at', best.verified_at,
    'production_release_gate', 'UNCHANGED'
  );
end
$$;

revoke all on function public.evaluate_identifier_requirement(text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.evaluate_identifier_requirement(text, text, text, text, text, text, text, text) to service_role;

-- Proposed Italian codice fiscale policies (NOT approved). Sources were supplied by the owner
-- as official Italian government guidance and have not been independently re-verified here.
insert into public.identifier_requirement_policies
  (policy_key, destination_iso2, identifier_type, transaction_type, document_family, classification, condition_note, source_url, source_title, source_note)
values
  ('IT.codice_fiscale.real_estate_purchase', 'IT', 'codice_fiscale', 'real_estate_purchase', null, 'REQUIRED',
   'Purchase of real estate in Italy.', 'https://consmiami.esteri.it/en/servizi-consolari-e-visti/servizi-per-il-cittadino-italiano/tax-identification-number-for-foreign-citizens-codice-fiscale/',
   'Consolato Generale d''Italia Miami — Codice fiscale', 'Owner-provided official source; pending verification and approval.'),
  ('IT.codice_fiscale.inheritance_acceptance', 'IT', 'codice_fiscale', 'inheritance_acceptance', null, 'REQUIRED',
   'Acceptance of an inheritance in Italy.', 'https://ambwashingtondc.esteri.it/en/servizi-consolari-e-visti/servizi-per-il-cittadino-italiano/codice-fiscale/',
   'Ambasciata d''Italia Washington — Codice fiscale', 'Owner-provided official source; pending verification and approval.'),
  ('IT.codice_fiscale.italian_tax_obligation', 'IT', 'codice_fiscale', 'italian_tax_obligation', null, 'REQUIRED',
   'Italian administrative and tax obligations.', 'https://www.agenziaentrate.gov.it/portale/web/english/nse/individuals/tax-identification-number-for-foreign-citizens',
   'Agenzia delle Entrate — Tax identification number for foreign citizens', 'Owner-provided official source; pending verification and approval.'),
  ('IT.codice_fiscale.banking', 'IT', 'codice_fiscale', 'banking', null, 'REQUIRED',
   'Opening or operating an Italian bank relationship.', 'https://conschicago.esteri.it/en/servizi-consolari-e-visti/servizi-per-il-cittadino-straniero/codice-fiscale/',
   'Consolato Generale d''Italia Chicago — Codice fiscale', 'Owner-provided official source; pending verification and approval.'),
  ('IT.codice_fiscale.financing', 'IT', 'codice_fiscale', 'financing', null, 'REQUIRED',
   'Obtaining financing in Italy.', 'https://conschicago.esteri.it/en/servizi-consolari-e-visti/servizi-per-il-cittadino-straniero/codice-fiscale/',
   'Consolato Generale d''Italia Chicago — Codice fiscale', 'Owner-provided official source; pending verification and approval.'),
  ('IT.codice_fiscale.contractual_transaction', 'IT', 'codice_fiscale', 'contractual_transaction', null, 'CONDITIONALLY_REQUIRED',
   'Applicable contractual transactions with Italian counterparties or authorities; applicability depends on the contract.', 'https://ambwashingtondc.esteri.it/en/servizi-consolari-e-visti/servizi-per-il-cittadino-italiano/codice-fiscale/',
   'Ambasciata d''Italia Washington — Codice fiscale', 'Owner-provided official source; pending verification and approval.'),
  ('IT.codice_fiscale.employment', 'IT', 'codice_fiscale', 'employment', null, 'REQUIRED',
   'Employment in Italy.', 'https://www.agenziaentrate.gov.it/portale/web/english/nse/individuals/tax-identification-number-for-foreign-citizens',
   'Agenzia delle Entrate — Tax identification number for foreign citizens', 'Owner-provided official source; pending verification and approval.'),
  ('IT.codice_fiscale.university_enrollment', 'IT', 'codice_fiscale', 'university_enrollment', null, 'REQUIRED',
   'Enrollment at an Italian university.', 'https://consmiami.esteri.it/en/servizi-consolari-e-visti/servizi-per-il-cittadino-italiano/tax-identification-number-for-foreign-citizens-codice-fiscale/',
   'Consolato Generale d''Italia Miami — Codice fiscale', 'Owner-provided official source; pending verification and approval.'),
  ('IT.codice_fiscale.citizenship', 'IT', 'codice_fiscale', null, 'citizenship', 'REVIEW_REQUIRED',
   'Citizenship-related documents: receiving-authority review.', null, null, 'No specific authoritative rule; preserve receiving-authority review.'),
  ('IT.codice_fiscale.vital_record', 'IT', 'codice_fiscale', null, 'vital_record', 'REVIEW_REQUIRED',
   'Birth, marriage and death certificate apostilles: receiving-authority review.', null, null, 'No specific authoritative rule; preserve receiving-authority review.'),
  ('IT.codice_fiscale.general_affidavit', 'IT', 'codice_fiscale', null, 'general_affidavit', 'REVIEW_REQUIRED',
   'General affidavits: transaction-specific review.', null, null, 'No specific authoritative rule; preserve transaction-specific review.'),
  ('IT.codice_fiscale.educational_authentication', 'IT', 'codice_fiscale', null, 'educational_authentication', 'REVIEW_REQUIRED',
   'Educational document authentication: receiving-authority review.', null, null, 'No specific authoritative rule; preserve receiving-authority review.')
on conflict (policy_key, policy_version) do nothing;

commit;
