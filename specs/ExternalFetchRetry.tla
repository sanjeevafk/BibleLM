---- MODULE ExternalFetchRetry ----
\* Models lib/bible-fetch.ts lines 80-151 (`fetchExternalWithTimeoutBudget`):
\* Retry loop bounded by totalBudget, cancelling retryable response bodies before sleep/retry.

EXTENDS Naturals

CONSTANTS
  MaxRetries,     \* 1
  TotalBudget,    \* 4 time ticks
  CancelBody      \* TRUE in current code, FALSE in broken mutation

VARIABLES
  attempt,        \* 0..(MaxRetries + 1)
  elapsed,        \* 0..TotalBudget
  unclosedBody,   \* BOOLEAN
  done,           \* BOOLEAN
  outcome         \* "pending" | "ok" | "non_retryable" | "retry_exhausted" | "net_fail"

vars == <<attempt, elapsed, unclosedBody, done, outcome>>

TypeOK ==
  /\ attempt \in 0..(MaxRetries + 1)
  /\ elapsed \in 0..TotalBudget
  /\ unclosedBody \in BOOLEAN
  /\ done \in BOOLEAN
  /\ outcome \in {"pending", "ok", "non_retryable", "retry_exhausted", "net_fail"}

NoUnclosedRetryBody ==
  (attempt > 0 /\ ~done) => ~unclosedBody

RetriesWithinBudget ==
  elapsed <= TotalBudget

Init ==
  /\ attempt = 0
  /\ elapsed = 0
  /\ unclosedBody = FALSE
  /\ done = FALSE
  /\ outcome = "pending"

AttemptOkOrFatal(res) ==
  /\ ~done
  /\ ~unclosedBody
  /\ elapsed < TotalBudget
  /\ res \in {"ok", "non_retryable"}
  /\ done' = TRUE
  /\ outcome' = res
  /\ UNCHANGED <<attempt, elapsed, unclosedBody>>

AttemptRetryableStatus ==
  /\ ~done
  /\ ~unclosedBody
  /\ elapsed < TotalBudget
  /\ elapsed' = elapsed + 1
  /\ IF attempt = MaxRetries
     THEN /\ done' = TRUE
          /\ outcome' = "retry_exhausted"
          /\ UNCHANGED <<attempt, unclosedBody>>
     ELSE /\ IF CancelBody THEN unclosedBody' = FALSE ELSE unclosedBody' = TRUE
          /\ attempt' = attempt + 1
          /\ UNCHANGED <<done, outcome>>

AttemptNetworkErr ==
  /\ ~done
  /\ ~unclosedBody
  /\ elapsed < TotalBudget
  /\ elapsed' = elapsed + 1
  /\ IF attempt = MaxRetries
     THEN /\ done' = TRUE
          /\ outcome' = "net_fail"
          /\ UNCHANGED attempt
     ELSE /\ attempt' = attempt + 1
          /\ UNCHANGED <<done, outcome>>
  /\ UNCHANGED unclosedBody

BudgetExhausted ==
  /\ ~done
  /\ elapsed >= TotalBudget
  /\ done' = TRUE
  /\ outcome' = "net_fail"
  /\ UNCHANGED <<attempt, elapsed, unclosedBody>>

DoneStutter ==
  /\ done
  /\ UNCHANGED vars

Next ==
  \/ AttemptOkOrFatal("ok") \/ AttemptOkOrFatal("non_retryable")
  \/ AttemptRetryableStatus
  \/ AttemptNetworkErr
  \/ BudgetExhausted
  \/ DoneStutter

Spec == Init /\ [][Next]_vars
====
