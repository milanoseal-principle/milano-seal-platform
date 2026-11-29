# Protected deployment delta for independent review

Production comparison base recorded by the release investigation is `6e937a4f48a5b43178c1173f69095669d481c879`. The intended application source is `d7419c5e6b12c063476162ceab6394903974fb0e`, the squash merge of PR #586. Its tree matches the passing PR head `cf4313e89b46e855fbe2c75b5ed2839bb7526971`. GitHub Actions run [46236649363](https://github.com/milanoseal-principle/milano-seal-platform/actions/runs/46236649363) validated that tree.

[Source comparison](https://github.com/milanoseal-principle/milano-seal-platform/compare/6e937a4f48a5b43178c1173f69095669d481c879...d7419c5e6b12c063476162ceab6394903974fb0e)

The production gate reported eight unresolved paths. The table also records the two changed paths covered by existing governed scope. Hashes cover the exact Git blobs on the intended application revision.

| Path | SHA-256 | Review focus | Current scope |
| --- | --- | --- | --- |
| `app/api/webhooks/resend/route.ts` | `79606bbd26a6b21c19a3ac56673196ac62d056414468944fcaa899953016faae` | Signed Resend event correlation and delivery evidence. | Existing governed scope |
| `supabase/migrations/20261127225503_persist_review_intake_receipt.sql` | `0b25bf3a852492fd1025779da98757f5e295850ff9a0fb6d6add835459d0efe1` | Durable intake receipt persistence. | Requires independent review |
| `supabase/migrations/20261128044258_fence_abandoned_review_intake.sql` | `a629d5a92223983822b6a9849d6c23970d6ad262621b81659d5a7c11fb96f70e` | Fenced abandoned intake recovery. | Requires independent review |
| `supabase/migrations/20261128045056_atomic_approved_retainer_instruction.sql` | `220bbb07b2a2a6528efbf7114cac3aa2c0d9e4bc7cf18449d32fabb254c0534e` | Atomic approved retainer persistence. | Requires independent review |
| `supabase/migrations/20261128144713_durable_client_quote_acceptance.sql` | `adc48c0b6350f50ab346604b1b36c0a0ce572b8f4e37d44b35f27695d666f88e` | Durable quote acceptance and retirement of legacy execution authority. | Requires independent review |
| `supabase/migrations/20261128151331_quote_acceptance_terms_supersession.sql` | `49d0c9525eeffb85af05c02f9dc18a8e733054c57dc50c545bf414e3dcb6f1da` | Terms supersession and reacceptance. | Requires independent review |
| `supabase/migrations/20261128152303_approved_automatic_quote_policy.sql` | `49c61b87750254a4b0c998c452e86859ce136569c607dabb9d8a820d66691f03` | Automatic quote policy approval and revocation. | Requires independent review |
| `supabase/migrations/20261128153224_persist_policy_authorized_quote.sql` | `e601bb361de325c74f107a669782005dd676342d7bf12025ecb57f8a54349fef` | Policy-bound pricing attestation and quote persistence. | Requires independent review |
| `tests/resendWebhookCorrelation.test.ts` | `189101298bfb9d39c3cc275355b1e868969dc31ee9d17fa5938bf53ce703cc55` | Signed event and lost-acknowledgement correlation regression. | Requires independent review |
| `tests/wise-payment-observation-notifications.test.ts` | `75b8a0abd425c56356a0344b1734f3f1a8d00c8b220bd0d656164f9174672ca0` | Verified settlement requirement for scheduling. | Existing governed scope |

## Reviewer decision

Review the comparison and record the decision against the bound application revision and exact file hashes. Examine migration order, RPC signatures and grants, financially authoritative writes, old/new application compatibility, and signed Resend correlation. Record any declined file separately and tie any replacement bytes to a new review.

This manifest records the review request. The independent approval, archive rehearsal, production SQL authorization, and deployment authorization are pending. The rehearsal target is archive `20261129T000602Z` using the existing `isolated-restore-drill.yml` workflow after effective branch rules and applicable approvals are verified.
