---- MODULE InflightDedupe ----
\* Models worker/routes/chat.ts lines 545-568:
\* Concurrent requests sharing one key in `inflightRequests`,
\* bounded by `MAX_INFLIGHT_REQUESTS`, evicted by `INFLIGHT_TTL_MS`,
\* and deleted on settle with or without identity check `GuardIdentity`.

EXTENDS Naturals, FiniteSets

CONSTANTS
  Requests,       \* Finite set of request IDs, e.g. {1, 2, 3}
  MaxInflight,    \* Corresponds to MAX_INFLIGHT_REQUESTS (e.g. 2)
  GuardIdentity   \* TRUE in current code (map.get(k) === p), FALSE in broken mutation

VARIABLES
  reqState,       \* Function Request -> {"idle", "waiting", "running", "done"}
  leaderOf,       \* Function Request -> Request \cup {0} (which pipelinePromise each waits on)
  mapEntry,       \* Request \cup {0}: current `inflightRequests.get(key)`
  mapSize,        \* 0..MaxInflight (models unrelated keys consuming capacity up to MaxInflight)
  ttlFired,       \* Function Request -> BOOLEAN (whether 30s TTL callback ran for req)
  cachedModel     \* {"none", "groq", "context_only"}

vars == <<reqState, leaderOf, mapEntry, mapSize, ttlFired, cachedModel>>

RunningLeaders == {r \in Requests : reqState[r] = "running"}

TypeOK ==
  /\ reqState \in [Requests -> {"idle", "waiting", "running", "done"}]
  /\ leaderOf \in [Requests -> Requests \cup {0}]
  /\ mapEntry \in Requests \cup {0}
  /\ mapSize \in 0..MaxInflight
  /\ ttlFired \in [Requests -> BOOLEAN]
  /\ cachedModel \in {"none", "groq", "context_only"}

\* Safety 1: No waiter ever stays attached to a settled leader while still waiting?
\* More fundamentally: a live active leader `p` currently pointed to by `mapEntry`
\* can NEVER be deleted from `inflightRequests` by an older leader's `.finally` or TTL!
ActiveLeaderNeverDeletedByOlder ==
  \A r \in Requests :
    (mapEntry # 0 /\ mapEntry = r) => reqState[r] = "running"

\* Safety 2 (Bounded concurrency without TTL expiry):
\* While an entry exists, new requests reuse it rather than spawning duplicates.
\* (Note: TTL firing while running CAN intentionally allow a second concurrent run;
\* we track whether duplicate runs ONLY occur after TTL fired or capacity filled.)
NoDuplicateRunUnlessTtlOrFull ==
  Cardinality(RunningLeaders) <= 1 \/ (\E r \in RunningLeaders : ttlFired[r]) \/ mapSize = MaxInflight

\* Safety 3: Cached response never contains "context_only" (worker/routes/chat.ts:378-379)
CacheNeverStoresFallback ==
  cachedModel # "context_only"

Init ==
  /\ reqState = [r \in Requests |-> "idle"]
  /\ leaderOf = [r \in Requests |-> 0]
  /\ mapEntry = 0
  /\ mapSize \in 0..(MaxInflight - 1)
  /\ ttlFired = [r \in Requests |-> FALSE]
  /\ cachedModel = "none"

\* Request r arrives when cache misses and hits inflightRequests.get(key)
ArriveHit(r) ==
  /\ reqState[r] = "idle"
  /\ mapEntry # 0
  /\ reqState' = [reqState EXCEPT ![r] = "waiting"]
  /\ leaderOf' = [leaderOf EXCEPT ![r] = mapEntry]
  /\ UNCHANGED <<mapEntry, mapSize, ttlFired, cachedModel>>

\* Request r arrives when inflightRequests.get(key) is empty -> starts executeUncachedPipeline
ArriveMiss(r) ==
  /\ reqState[r] = "idle"
  /\ mapEntry = 0
  /\ reqState' = [reqState EXCEPT ![r] = "running"]
  /\ leaderOf' = [leaderOf EXCEPT ![r] = r]
  /\ IF mapSize < MaxInflight
     THEN /\ mapEntry' = r
          /\ mapSize' = mapSize + 1
     ELSE /\ mapEntry' = 0
          /\ UNCHANGED mapSize
  /\ UNCHANGED <<ttlFired, cachedModel>>

\* executeUncachedPipeline finishes for leader r, writes cache unless context-only, runs .finally
SettleLeader(r, resultModel) ==
  /\ reqState[r] = "running"
  /\ resultModel \in {"groq", "context_only"}
  /\ reqState' = [q \in Requests |->
        IF q = r \/ (reqState[q] = "waiting" /\ leaderOf[q] = r)
        THEN "done"
        ELSE reqState[q]]
  /\ IF (GuardIdentity /\ mapEntry = r) \/ (~GuardIdentity /\ mapEntry # 0)
     THEN /\ mapEntry' = 0
          /\ mapSize' = IF mapSize > 0 THEN mapSize - 1 ELSE 0
     ELSE /\ UNCHANGED <<mapEntry, mapSize>>
  /\ IF resultModel # "context_only"
     THEN cachedModel' = resultModel
     ELSE UNCHANGED cachedModel
  /\ UNCHANGED <<leaderOf, ttlFired>>

\* 30s INFLIGHT_TTL_MS timer fires for leader r
TtlExpire(r) ==
  /\ reqState[r] = "running"
  /\ ~ttlFired[r]
  /\ ttlFired' = [ttlFired EXCEPT ![r] = TRUE]
  /\ IF (GuardIdentity /\ mapEntry = r) \/ (~GuardIdentity /\ mapEntry # 0)
     THEN /\ mapEntry' = 0
          /\ mapSize' = IF mapSize > 0 THEN mapSize - 1 ELSE 0
     ELSE /\ UNCHANGED <<mapEntry, mapSize>>
  /\ UNCHANGED <<reqState, leaderOf, cachedModel>>

\* Unrelated keys entering/leaving capacity pool (when mapEntry = 0 or below cap)
\* Kept bounded by allowing requests to simply terminate cleanly (no deadlock check needed or stutter)
DoneStutter ==
  /\ \A r \in Requests : reqState[r] = "done"
  /\ mapEntry = 0
  /\ UNCHANGED vars

Next ==
  \/ \E r \in Requests :
       ArriveHit(r) \/ ArriveMiss(r) \/ TtlExpire(r)
       \/ SettleLeader(r, "groq") \/ SettleLeader(r, "context_only")
  \/ DoneStutter

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ \A r \in Requests : WF_vars(ArriveHit(r) \/ ArriveMiss(r) \/ SettleLeader(r, "groq") \/ SettleLeader(r, "context_only"))

\* Liveness: Every request eventually finishes (no stuck waiting) and mapEntry clears
EventuallyAllDone ==
  <>(\A r \in Requests : reqState[r] = "done" /\ mapEntry = 0)
====
