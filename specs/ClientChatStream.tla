---- MODULE ClientChatStream ----
\* Models components/useNativeChat.ts (lines 76-235):
\* Rapid consecutive submits / abort / SSE start, text-delta (rAF),
\* finish, error, and mid-stream network failure.

EXTENDS Naturals

CONSTANTS
  Streams,        \* e.g. {1, 2}
  GuardGen,       \* TRUE = current `streamGenerationRef.current !== generation` guards
  ClearPhaseOnErr \* TRUE = current code (finish/error/success clear phase to "none"), FALSE = historical stuck-phase bug

VARIABLES
  curGen,         \* 0..2
  uiStatus,       \* "ready" | "submitted" | "streaming" | "error"
  msgOwner,       \* 0 \cup Streams: which stream owns the active assistant bubble
  phase,          \* "none" | "synthesizing"
  msgHasContent,  \* BOOLEAN
  stage,          \* [Streams -> {"idle", "fetching", "reading", "ended"}]
  pendingDelta,   \* [Streams -> BOOLEAN]
  rafPending,     \* [Streams -> BOOLEAN]
  sseError        \* [Streams -> BOOLEAN]

vars == <<curGen, uiStatus, msgOwner, phase, msgHasContent, stage, pendingDelta, rafPending, sseError>>

TypeOK ==
  /\ curGen \in 0..2
  /\ uiStatus \in {"ready", "submitted", "streaming", "error"}
  /\ msgOwner \in 0..2
  /\ phase \in {"none", "synthesizing"}
  /\ msgHasContent \in BOOLEAN
  /\ stage \in [Streams -> {"idle", "fetching", "reading", "ended"}]
  /\ pendingDelta \in [Streams -> BOOLEAN]
  /\ rafPending \in [Streams -> BOOLEAN]
  /\ sseError \in [Streams -> BOOLEAN]

\* Safety 1: An older stream never hijacks msgOwner after a newer stream started
OwnerMatchesLatestOrEmpty ==
  msgOwner = 0 \/ msgOwner = curGen

\* Safety 2: Once status returns to ready/error, bubble should never still show "synthesizing"
NoStuckSynthesizingPhase ==
  (uiStatus \in {"ready", "error"}) => phase = "none"

\* Safety 3: No empty assistant shell left visible when ready/error
NoEmptyShellAtRest ==
  (uiStatus \in {"ready", "error"} /\ msgOwner # 0) => msgHasContent

Init ==
  /\ curGen = 0
  /\ uiStatus = "ready"
  /\ msgOwner = 0
  /\ phase = "none"
  /\ msgHasContent = FALSE
  /\ stage = [s \in Streams |-> "idle"]
  /\ pendingDelta = [s \in Streams |-> FALSE]
  /\ rafPending = [s \in Streams |-> FALSE]
  /\ sseError = [s \in Streams |-> FALSE]

\* Submit / sendMessage (useNativeChat.ts:76-84,250-265)
SubmitNext(s) ==
  /\ s = curGen + 1
  /\ s \in Streams
  /\ stage[s] = "idle"
  /\ curGen' = s
  /\ uiStatus' = "submitted"
  /\ msgOwner' = s
  /\ phase' = "none"
  /\ msgHasContent' = FALSE
  /\ stage' = [stage EXCEPT ![s] = "fetching"]
  /\ UNCHANGED <<pendingDelta, rafPending, sseError>>

\* fetch resolves with 200 stream body (useNativeChat.ts:153-173)
FetchOk(s) ==
  /\ stage[s] = "fetching"
  /\ (~GuardGen \/ curGen = s)
  /\ stage' = [stage EXCEPT ![s] = "reading"]
  /\ UNCHANGED <<curGen, uiStatus, msgOwner, phase, msgHasContent, pendingDelta, rafPending, sseError>>

\* fetch interrupted by AbortError or HTTP error / empty stream (useNativeChat.ts:165-171,214-230)
FetchAbortOrFail(s, isAbort) ==
  /\ stage[s] = "fetching"
  /\ isAbort \in BOOLEAN
  /\ stage' = [stage EXCEPT ![s] = "ended"]
  /\ IF (~GuardGen \/ curGen = s)
     THEN /\ msgOwner' = IF ~msgHasContent THEN 0 ELSE msgOwner
          /\ uiStatus' = IF isAbort THEN "ready" ELSE "error"
          /\ phase' = IF ClearPhaseOnErr THEN "none" ELSE phase
     ELSE UNCHANGED <<msgOwner, uiStatus, phase>>
  /\ UNCHANGED <<curGen, msgHasContent, pendingDelta, rafPending, sseError>>

\* SSE 'start' frame (useNativeChat.ts:126-136)
SseStart(s) ==
  /\ stage[s] = "reading"
  /\ (~GuardGen \/ curGen = s)
  /\ phase' = "synthesizing"
  /\ uiStatus' = "streaming"
  /\ IF pendingDelta[s]
     THEN /\ msgHasContent' = TRUE
          /\ pendingDelta' = [pendingDelta EXCEPT ![s] = FALSE]
          /\ rafPending' = [rafPending EXCEPT ![s] = FALSE]
     ELSE UNCHANGED <<msgHasContent, pendingDelta, rafPending>>
  /\ UNCHANGED <<curGen, msgOwner, stage, sseError>>

\* SSE 'text-delta' buffers chunk & queues rAF (useNativeChat.ts:137-138,95-107)
SseDelta(s) ==
  /\ stage[s] = "reading"
  /\ (~GuardGen \/ curGen = s)
  /\ pendingDelta' = [pendingDelta EXCEPT ![s] = TRUE]
  /\ rafPending' = [rafPending EXCEPT ![s] = TRUE]
  /\ UNCHANGED <<curGen, uiStatus, msgOwner, phase, msgHasContent, stage, sseError>>

\* rAF callback fires flushPendingDelta (useNativeChat.ts:80-93,102-105)
RafFire(s) ==
  /\ rafPending[s]
  /\ rafPending' = [rafPending EXCEPT ![s] = FALSE]
  /\ IF (~GuardGen \/ (curGen = s /\ pendingDelta[s]))
     THEN /\ pendingDelta' = [pendingDelta EXCEPT ![s] = FALSE]
          /\ msgHasContent' = TRUE
          /\ uiStatus' = "streaming"
          /\ msgOwner' = IF GuardGen THEN msgOwner ELSE s
     ELSE /\ UNCHANGED <<pendingDelta, msgHasContent, uiStatus, msgOwner>>
  /\ UNCHANGED <<curGen, phase, stage, sseError>>

\* SSE 'finish' frame clears phase: undefined (useNativeChat.ts:139-144)
SseFinish(s) ==
  /\ stage[s] = "reading"
  /\ (~GuardGen \/ curGen = s)
  /\ phase' = "none"
  /\ IF pendingDelta[s]
     THEN /\ msgHasContent' = TRUE
          /\ pendingDelta' = [pendingDelta EXCEPT ![s] = FALSE]
          /\ rafPending' = [rafPending EXCEPT ![s] = FALSE]
     ELSE UNCHANGED <<msgHasContent, pendingDelta, rafPending>>
  /\ UNCHANGED <<curGen, uiStatus, msgOwner, stage, sseError>>

\* Stream completes or errors cleanly/abruptly after partial deltas (useNativeChat.ts:202-231)
StreamSettle(s, abruptErr) ==
  /\ stage[s] = "reading"
  /\ abruptErr \in BOOLEAN
  /\ stage' = [stage EXCEPT ![s] = "ended"]
  /\ IF (~GuardGen \/ curGen = s)
     THEN /\ IF pendingDelta[s]
             THEN /\ msgHasContent' = TRUE
                  /\ pendingDelta' = [pendingDelta EXCEPT ![s] = FALSE]
                  /\ rafPending' = [rafPending EXCEPT ![s] = FALSE]
             ELSE UNCHANGED <<msgHasContent, pendingDelta, rafPending>>
          /\ LET hasCont == msgHasContent \/ pendingDelta[s]
             IN /\ msgOwner' = IF ~hasCont THEN 0 ELSE msgOwner
                /\ uiStatus' = IF abruptErr \/ sseError[s] THEN "error" ELSE "ready"
                /\ phase' = IF ClearPhaseOnErr THEN "none" ELSE phase
     ELSE UNCHANGED <<msgOwner, uiStatus, phase, msgHasContent, pendingDelta, rafPending>>
  /\ UNCHANGED <<curGen, sseError>>

DoneStutter ==
  /\ \A s \in Streams : stage[s] = "ended" /\ ~rafPending[s]
  /\ UNCHANGED vars

Next ==
  \/ \E s \in Streams :
       SubmitNext(s)
       \/ FetchOk(s)
       \/ FetchAbortOrFail(s, TRUE) \/ FetchAbortOrFail(s, FALSE)
       \/ SseStart(s) \/ SseDelta(s) \/ RafFire(s) \/ SseFinish(s)
       \/ StreamSettle(s, TRUE) \/ StreamSettle(s, FALSE)
  \/ DoneStutter

Spec == Init /\ [][Next]_vars
====
