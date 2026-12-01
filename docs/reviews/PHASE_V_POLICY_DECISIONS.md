# Phase V — policy decisions awaiting explicit owner approval

Status: **NOT APPROVED.** Prepared by the change author for the owner. Until each decision is recorded
by the owner, the current restriction stays in force exactly as described. Approving a decision does
not change code by itself: each names the governed change it would authorize.

## 1. Italian identifier (codice fiscale) requirement

| | |
|---|---|
| Current behavior | `record_document_release` refuses release for **every** Matter whose destination contains "Italy" unless a confirmed codice fiscale lock exists (governed exact-match lock, check-letter validation, masked responses). |
| Why a decision is needed | The repository's identifier schema governs *how* a codice fiscale is matched, not *when* it is required. The universal Italy scope is not source-backed per document family, transaction or receiving authority. Identifier policies from migration 176 are recorded as proposed, not active. |
| Options | (A) Keep the universal requirement (no change). (B) Approve a per-document-family / receiving-authority requirement table with cited sources, after which a reviewed forward migration narrows the release check to those families. |
| Default until decided | (A). Italy release stays blocked without the lock. |

## 2. Release of translation-derived final packets

| | |
|---|---|
| Current behavior | Governed translation jobs (migration 177) produce lineage-bound, independently QC'd translations and `matter_translation_readiness` reports readiness, but the release policy does not permit releasing a final packet derived from a translation; the readiness gate is reported, not enforced. |
| Options | (A) Keep translation-derived packets unreleasable (no change). (B) Approve release when readiness is complete (lineage to the exact source version, independent QC, receiving-authority requirement satisfied); a reviewed forward change then makes readiness a release precondition for such packets. |
| Default until decided | (A). |

## 3. Professional financial visibility

| | |
|---|---|
| Current behavior | Professionals see stage, payment posture, execution, authentication and courier status for Matters attributed to them, with no amounts, invoices or margins (verified in acceptance: no money fields). |
| Options | (A) Keep no amounts (no change). (B) Show approved-invoice totals and paid/outstanding status for attributed Matters only when the client has consented to professional billing visibility; never margins, provider costs or other clients. |
| Default until decided | (A). |

## Separately gated (not policy text here)

Checkout activation, production migration authorization, and Tiffany's Wise settlement verification
remain owner actions recorded in the completion matrix.
