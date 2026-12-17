---- MODULE LlmFallbackChain ----
\* Models lib/llm-fallback.ts lines 210-319 (`generateWithFallback`):
\* Primary Groq stream -> Secondary Groq stream -> Workers AI -> context-only.

EXTENDS Naturals

CONSTANTS
  HasKey,         \* BOOLEAN
  HasAiBinding,   \* BOOLEAN
  BufferChunks,   \* FALSE when streaming incrementally via onChunk
  GuardMidStream  \* TRUE: never fall back once emittedCount > 0

VARIABLES
  step,           \* "primary" | "secondary" | "workers_ai" | "done"
  primaryStatus,  \* "unrun" | "streaming" | "ok" | "retryable_err" | "auth_err" | "empty"
  emittedModel,   \* "none" | "primary" | "secondary" | "workers_ai" | "conflict"
  emittedCount,   \* 0..2
  resultModel,    \* "none" | "primary" | "secondary" | "workers_ai" | "context_only"
  finalFallback,  \* BOOLEAN
  timingCalls     \* 0..2

vars == <<step, primaryStatus, emittedModel, emittedCount, resultModel, finalFallback, timingCalls>>

TypeOK ==
  /\ step \in {"primary", "secondary", "workers_ai", "done"}
  /\ primaryStatus \in {"unrun", "streaming", "ok", "retryable_err", "auth_err", "empty"}
  /\ emittedModel \in {"none", "primary", "secondary", "workers_ai", "conflict"}
  /\ emittedCount \in 0..2
  /\ resultModel \in {"none", "primary", "secondary", "workers_ai", "context_only"}
  /\ finalFallback \in BOOLEAN
  /\ timingCalls \in 0..2

NoPartialChunkLeak ==
  /\ emittedModel # "conflict"
  /\ (emittedModel = "primary" => primaryStatus \in {"streaming", "ok", "retryable_err", "auth_err", "empty"})
  /\ ((step = "done" /\ emittedCount > 0) => emittedModel = resultModel)

AuthErrorSkipsSecondary ==
  (primaryStatus = "auth_err") => step # "secondary"

ContextOnlyOnlyWhenAllFail ==
  (step = "done" /\ resultModel = "context_only") => finalFallback

SingleTimingCallback ==
  (step = "done") => timingCalls = 1

Init ==
  /\ step = IF HasKey THEN "primary" ELSE IF HasAiBinding THEN "workers_ai" ELSE "done"
  /\ primaryStatus = "unrun"
  /\ emittedModel = "none"
  /\ emittedCount = 0
  /\ resultModel = IF ~HasKey /\ ~HasAiBinding THEN "context_only" ELSE "none"
  /\ finalFallback = (~HasKey /\ ~HasAiBinding)
  /\ timingCalls = IF ~HasKey /\ ~HasAiBinding THEN 1 ELSE 0

PrimaryPartialChunk ==
  /\ step = "primary"
  /\ primaryStatus \in {"unrun", "streaming"}
  /\ primaryStatus' = "streaming"
  /\ IF ~BufferChunks
     THEN /\ emittedModel' = IF emittedModel \in {"none", "primary"} THEN "primary" ELSE "conflict"
          /\ emittedCount' = IF emittedCount < 2 THEN emittedCount + 1 ELSE 2
     ELSE UNCHANGED <<emittedModel, emittedCount>>
  /\ UNCHANGED <<step, resultModel, finalFallback, timingCalls>>

PrimaryFinishOk ==
  /\ step = "primary"
  /\ primaryStatus' = "ok"
  /\ step' = "done"
  /\ emittedModel' = "primary"
  /\ emittedCount' = 1
  /\ resultModel' = "primary"
  /\ finalFallback' = FALSE
  /\ timingCalls' = timingCalls + 1

PrimaryFail(kind) ==
  /\ step = "primary"
  /\ kind \in {"retryable_err", "auth_err", "empty"}
  /\ primaryStatus' = kind
  /\ IF GuardMidStream /\ emittedCount > 0
     THEN /\ step' = "done"
          /\ resultModel' = "primary"
          /\ finalFallback' = FALSE
          /\ timingCalls' = timingCalls + 1
     ELSE /\ IF kind \in {"retryable_err", "empty"}
             THEN step' = "secondary"
             ELSE step' = IF HasAiBinding THEN "workers_ai" ELSE "done"
          /\ IF kind = "auth_err" /\ ~HasAiBinding
             THEN /\ resultModel' = "context_only"
                  /\ finalFallback' = TRUE
                  /\ timingCalls' = timingCalls + 1
             ELSE UNCHANGED <<resultModel, finalFallback, timingCalls>>
  /\ UNCHANGED <<emittedModel, emittedCount>>

SecondaryOutcome(ok) ==
  /\ step = "secondary"
  /\ ok \in BOOLEAN
  /\ IF ok
     THEN /\ step' = "done"
          /\ emittedModel' = IF emittedModel = "none" THEN "secondary" ELSE "conflict"
          /\ emittedCount' = IF emittedCount < 2 THEN emittedCount + 1 ELSE 2
          /\ resultModel' = "secondary"
          /\ finalFallback' = FALSE
          /\ timingCalls' = timingCalls + 1
     ELSE /\ step' = IF HasAiBinding THEN "workers_ai" ELSE "done"
          /\ IF ~HasAiBinding
             THEN /\ resultModel' = "context_only"
                  /\ finalFallback' = TRUE
                  /\ timingCalls' = timingCalls + 1
             ELSE UNCHANGED <<resultModel, finalFallback, timingCalls>>
          /\ UNCHANGED <<emittedModel, emittedCount>>
  /\ UNCHANGED primaryStatus

WorkersAiOutcome(ok) ==
  /\ step = "workers_ai"
  /\ ok \in BOOLEAN
  /\ step' = "done"
  /\ timingCalls' = timingCalls + 1
  /\ IF ok
     THEN /\ emittedModel' = IF emittedModel = "none" THEN "workers_ai" ELSE "conflict"
          /\ emittedCount' = IF emittedCount < 2 THEN emittedCount + 1 ELSE 2
          /\ resultModel' = "workers_ai"
          /\ finalFallback' = FALSE
     ELSE /\ resultModel' = "context_only"
          /\ finalFallback' = TRUE
          /\ UNCHANGED <<emittedModel, emittedCount>>
  /\ UNCHANGED primaryStatus

DoneStutter ==
  /\ step = "done"
  /\ UNCHANGED vars

Next ==
  \/ PrimaryPartialChunk
  \/ PrimaryFinishOk
  \/ PrimaryFail("retryable_err") \/ PrimaryFail("auth_err") \/ PrimaryFail("empty")
  \/ SecondaryOutcome(TRUE) \/ SecondaryOutcome(FALSE)
  \/ WorkersAiOutcome(TRUE) \/ WorkersAiOutcome(FALSE)
  \/ DoneStutter

Spec == Init /\ [][Next]_vars
====
