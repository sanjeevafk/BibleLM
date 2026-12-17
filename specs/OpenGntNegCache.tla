---- MODULE OpenGntNegCache ----
\* Models lib/opengnt.ts lines 94-146 (`loadLayer`) + lib/datasets/base.ts:
\* In-flight dedupe (`inFlight`) + negative caching when a transient I/O / decompression
\* error happens inside `try { ... } catch` vs separating missing-index/ENOENT from transient failures.

EXTENDS Naturals

CONSTANTS
  Tasks,          \* {1, 2}
  EvictOnTransientErr \* TRUE = current code (transient load failures are not negative-cached), FALSE = historical cache-poisoning bug

VARIABLES
  bookCached,     \* "unset" | "null" | "data"
  inFlight,       \* 0 \cup Tasks
  ioHealthy,      \* BOOLEAN
  taskState       \* [Tasks -> {"idle", "waiting", "running", "done_null", "done_data"}]

vars == <<bookCached, inFlight, ioHealthy, taskState>>

TypeOK ==
  /\ bookCached \in {"unset", "null", "data"}
  /\ inFlight \in 0..2
  /\ ioHealthy \in BOOLEAN
  /\ taskState \in [Tasks -> {"idle", "waiting", "running", "done_null", "done_data"}]

NoPermanentErrorPoison ==
  bookCached # "null"

Init ==
  /\ bookCached = "unset"
  /\ inFlight = 0
  /\ ioHealthy \in BOOLEAN
  /\ taskState = [t \in Tasks |-> "idle"]

CallHitCache(t) ==
  /\ taskState[t] = "idle"
  /\ bookCached # "unset"
  /\ taskState' = [taskState EXCEPT ![t] = IF bookCached = "data" THEN "done_data" ELSE "done_null"]
  /\ UNCHANGED <<bookCached, inFlight, ioHealthy>>

CallJoinInflight(t) ==
  /\ taskState[t] = "idle"
  /\ bookCached = "unset"
  /\ inFlight # 0
  /\ taskState' = [taskState EXCEPT ![t] = "waiting"]
  /\ UNCHANGED <<bookCached, inFlight, ioHealthy>>

CallStartLoad(t) ==
  /\ taskState[t] = "idle"
  /\ bookCached = "unset"
  /\ inFlight = 0
  /\ inFlight' = t
  /\ taskState' = [taskState EXCEPT ![t] = "running"]
  /\ UNCHANGED <<bookCached, ioHealthy>>

LoadTransientFail(t) ==
  /\ inFlight = t
  /\ taskState[t] = "running"
  /\ ~ioHealthy
  /\ bookCached' = IF EvictOnTransientErr THEN "unset" ELSE "null"
  /\ inFlight' = 0
  /\ taskState' = [q \in Tasks |->
        IF q = t \/ taskState[q] = "waiting" THEN "done_null" ELSE taskState[q]]
  /\ UNCHANGED ioHealthy

LoadOk(t) ==
  /\ inFlight = t
  /\ taskState[t] = "running"
  /\ ioHealthy
  /\ bookCached' = "data"
  /\ inFlight' = 0
  /\ taskState' = [q \in Tasks |->
        IF q = t \/ taskState[q] = "waiting" THEN "done_data" ELSE taskState[q]]
  /\ UNCHANGED ioHealthy

IoRecovers ==
  /\ ~ioHealthy
  /\ ioHealthy' = TRUE
  /\ UNCHANGED <<bookCached, inFlight, taskState>>

DoneStutter ==
  /\ \A t \in Tasks : taskState[t] \in {"done_null", "done_data"}
  /\ UNCHANGED vars

Next ==
  \/ \E t \in Tasks : CallHitCache(t) \/ CallJoinInflight(t) \/ CallStartLoad(t) \/ LoadTransientFail(t) \/ LoadOk(t)
  \/ IoRecovers
  \/ DoneStutter

Spec == Init /\ [][Next]_vars
====
