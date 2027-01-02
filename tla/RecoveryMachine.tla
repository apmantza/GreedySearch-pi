---------------------------- MODULE RecoveryMachine ----------------------------
(***************************************************************************)
(* Headless -> visible retry, abstracted from                              *)
(* src/search/visible-retry.mjs and src/search/recovery.mjs:               *)
(*   blocked -> kill+relaunch visible -> retry1 -> retry2                  *)
(*           -> wait for a person to solve the challenge -> retry3         *)
(*           -> needs-human hold (the window stays open)                   *)
(*                                                                         *)
(* Account walls (rate-limit, login-required) must never be asked again.   *)
(* The browser kill itself is abstracted (the lifecycle model covers its   *)
(* blast radius), and so is the return to headless Chrome at the end.      *)
(***************************************************************************)
EXTENDS Integers

CONSTANT Searcher

None == "none"

\* Block classification (envelope.blockedBy / verificationResult):
\*   session  -- Cloudflare/Turnstile/timeout: visible cookies may help
\*   account  -- rate-limit/login-required: ACCOUNT_WALLS
\*   manual   -- needs-human verification
Kinds == {"session", "account", "manual"}

\* Phases are monotone: no action returns a search to an earlier phase.
\* This is what bounds retry depth structurally (no retry loop possible).
Phases == {"searching", "blocked", "retry1", "retry2", "waiting", "retry3", "done", "hold", "failed"}

VARIABLES
  phase,     \* per-searcher phase
  kind,      \* per-searcher block classification (None while unblocked)
  chrome     \* shared browser mode: "headless" | "visible"

vars == <<phase, kind, chrome>>

Init ==
  /\ phase = [s \in Searcher |-> "searching"]
  /\ kind  = [s \in Searcher |-> None]
  /\ chrome = "headless"

StartSearch(s) == phase[s] = "searching"
  /\ phase' = [phase EXCEPT ![s] = "blocked"]
  /\ UNCHANGED <<kind, chrome>>

\* The extractor fails with a classified block (envelope attached).
Block(s, k) == phase[s] = "blocked" /\ kind[s] = None
  /\ kind' = [kind EXCEPT ![s] = k]
  /\ UNCHANGED <<phase, chrome>>

\* findBlockedEngines: an engine to ask again, blocked by something that a
\* window can change, in a search that had no window yet.
\* Escalation kills the shared Chrome and relaunches visible (abstracted).
Escalate(s) ==
  /\ phase[s] = "blocked"
  /\ kind[s] \in {"session", "manual"}
  /\ chrome = "headless"
  /\ phase' = [phase EXCEPT ![s] = "retry1"]
  /\ chrome' = "visible"
  /\ UNCHANGED kind

\* Non-recoverable or (single-engine path only) no-recovery-engine:
\* the original error propagates, no visible attempt.
FailFast(s) == phase[s] = "blocked" /\ kind[s] # None
  /\ phase' = [phase EXCEPT ![s] = "failed"]
  /\ UNCHANGED <<kind, chrome>>

\* What becomes of a search after a visible try: an account wall ends it.
After(s, outcome, next) ==
  /\ phase' = [phase EXCEPT ![s] =
       CASE outcome = "ok"      -> "done"
         [] outcome = "account" -> "failed"
         [] OTHER               -> next]
  /\ kind' = [kind EXCEPT ![s] = IF outcome = "ok" THEN None ELSE outcome]
  /\ UNCHANGED chrome

Retry1(s, outcome) == phase[s] = "retry1" /\ After(s, outcome, "retry2")

\* The challenge may have passed during the first, leaving its cookies.
Retry2(s, outcome) == phase[s] = "retry2" /\ After(s, outcome, "waiting")

\* waitForChallengeCleared: solved by a person, or not in time.
Wait(s, solved) == phase[s] = "waiting"
  /\ phase' = [phase EXCEPT ![s] = IF solved THEN "retry3" ELSE "hold"]
  /\ UNCHANGED <<kind, chrome>>

Retry3(s, outcome) == phase[s] = "retry3" /\ After(s, outcome, "hold")

Next ==
     (\E s \in Searcher : StartSearch(s))
  \/ (\E s \in Searcher : \E k \in Kinds : Block(s, k))
  \/ (\E s \in Searcher : Escalate(s))
  \/ (\E s \in Searcher : FailFast(s))
  \/ (\E s \in Searcher : \E o \in Kinds \cup {"ok"} :
        Retry1(s, o) \/ Retry2(s, o) \/ Retry3(s, o))
  \/ (\E s \in Searcher : \E solved \in BOOLEAN : Wait(s, solved))

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------------

InvTypeOK ==
  /\ phase \in [Searcher -> Phases]
  /\ kind \in [Searcher -> Kinds \cup {None}]
  /\ chrome \in {"headless", "visible"}

\* An account wall never leads to another try, nor to a wait for a person.
InvAccountNeverRetries == \A s \in Searcher :
  kind[s] = "account" => phase[s] \in {"blocked", "failed"}

\* A person is only asked for where there is a window, and it stays open.
InvWindowWhileRetrying == \A s \in Searcher :
  phase[s] \in {"retry1", "retry2", "waiting", "retry3", "hold"} => chrome = "visible"

=============================================================================
\* Modification History
\* Created 2026-08 (engine-removal session, second modeling round)
\* 2027-01 one retry for a single engine and for all; account walls end it (#73)
=============================================================================
