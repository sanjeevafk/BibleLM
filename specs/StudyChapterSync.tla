---- MODULE StudyChapterSync ----
\* Models components/study/StudyPane.tsx (lines 75-93) paired with
\* lib/study-data.ts (lines 90-103 `getTranslationsIndex` + `fetchStudyChapter`):
\* Rapid chapter switches + transient index fetch failures.

EXTENDS Naturals

CONSTANTS
  Chapters,       \* {1, 2}
  EvictFailedIdx  \* TRUE = current code (only cache non-null index), FALSE = historical bad-empty cache bug

VARIABLES
  target,         \* 1..2 (active selected chapter)
  activeReq,      \* 0..2 (latest non-cancelled in-flight chapter)
  uiStatus,       \* "loading" | "error" | "ready"
  uiChapter,      \* 0..2
  indexState,     \* "empty" | "bad_empty" | "loaded"
  netHealthy      \* BOOLEAN (network can recover after transient failure)

vars == <<target, activeReq, uiStatus, uiChapter, indexState, netHealthy>>

TypeOK ==
  /\ target \in Chapters
  /\ activeReq \in 0..2
  /\ uiStatus \in {"loading", "error", "ready"}
  /\ uiChapter \in 0..2
  /\ indexState \in {"empty", "bad_empty", "loaded"}
  /\ netHealthy \in BOOLEAN

\* Safety: StudyPane never displays a different chapter than `target` when `ready`
UiNeverShowsStaleChapter ==
  (uiStatus = "ready") => uiChapter = target

\* Liveness / Recovery promise: once network becomes healthy, retrying/switching can eventually load `target`
NoPermanentIndexPoison ==
  indexState # "bad_empty"

Init ==
  /\ target = 1
  /\ activeReq = 1
  /\ uiStatus = "loading"
  /\ uiChapter = 0
  /\ indexState = "empty"
  /\ netHealthy \in BOOLEAN

SwitchChapter(c) ==
  /\ c \in Chapters
  /\ c # target
  /\ target' = c
  /\ activeReq' = c
  /\ uiStatus' = "loading"
  /\ uiChapter' = 0
  /\ UNCHANGED <<indexState, netHealthy>>

\* Index fetch attempt returns null on transient network failure -> with EvictFailedIdx=TRUE the failure is not cached
IndexFail ==
  /\ activeReq # 0
  /\ ~netHealthy
  /\ indexState = "empty"
  /\ indexState' = IF EvictFailedIdx THEN "empty" ELSE "bad_empty"
  /\ uiStatus' = "error"
  /\ uiChapter' = 0
  /\ activeReq' = 0
  /\ UNCHANGED <<target, netHealthy>>

IndexSucceed ==
  /\ activeReq # 0
  /\ netHealthy
  /\ indexState = "empty"
  /\ indexState' = "loaded"
  /\ UNCHANGED <<target, activeReq, uiStatus, uiChapter, netHealthy>>

FetchBookFailOrBadIndex ==
  /\ activeReq # 0
  /\ indexState = "bad_empty"
  /\ uiStatus' = "error"
  /\ uiChapter' = 0
  /\ activeReq' = 0
  /\ UNCHANGED <<target, indexState, netHealthy>>

FetchBookSucceed ==
  /\ activeReq # 0
  /\ indexState = "loaded"
  /\ netHealthy
  /\ uiStatus' = "ready"
  /\ uiChapter' = activeReq
  /\ activeReq' = 0
  /\ UNCHANGED <<target, indexState, netHealthy>>

NetworkRecovers ==
  /\ ~netHealthy
  /\ netHealthy' = TRUE
  /\ UNCHANGED <<target, activeReq, uiStatus, uiChapter, indexState>>

DoneStutter ==
  /\ activeReq = 0
  /\ uiStatus = "ready"
  /\ UNCHANGED vars

Next ==
  \/ \E c \in Chapters : SwitchChapter(c)
  \/ IndexFail
  \/ IndexSucceed
  \/ FetchBookFailOrBadIndex
  \/ FetchBookSucceed
  \/ NetworkRecovers
  \/ DoneStutter

Spec == Init /\ [][Next]_vars
====
