# CourtSync Matchmaking and Architecture

This is a focused technical briefing on how CourtSync selects players for singles and doubles, turns the queue into court lineups, and records the result. It is intended as source material for a presentation. Matchmaking behavior described below reflects the current implementation; it is not a claim that the system solves a mathematically optimal tournament draw.

## 1. Matchmaking at a glance

```text
Scheduled session roster
        │
        ├── player format preference (singles or doubles)
        ├── queue timestamp (joinedAt)
        └── rating data (used mainly as an ordering tie-breaker)
        │
        ▼
Organiser sets court formats and starts the session
        │
        ▼
Find free courts → filter eligible queue by court format
        │
        ▼
Prioritise the queue and select a lineup
        │
        ├── singles: 2 players
        └── doubles: 4 players, arranged as two teams
        │
        ▼
Create proposed lineups → organiser reviews/edits → starts matches
        │
        ▼
Organiser records score and winner → ratings/history update
        │
        └── release players back into queue → propose the next lineup
```

The main implementation is in `server/src/modules/sessions/session.controller.ts` (`getFreeCourts`, `buildWaitingMatches`, `choosePlayersForMatch`, `updateMatchRatings`) and `server/src/modules/sessions/organiser.routes.ts` (session start and match operations).

## 2. Inputs and stored data

### Session roster entries

Each session stores its own player roster. A roster entry includes:

- `username` and `isGuest`, distinguishing an account from a session-only guest.
- `preferredFormat`: `singles` or `doubles`.
- `joinedAt`: queue-order timestamp; after a player finishes a match, it is refreshed so they re-enter behind players who have waited longer.
- `rating`, `rd` (rating deviation), and `vol` (rating volatility), used for rating updates and available to the matching process.
- Optional age and playing-level information.

The club stores which formats are allowed and its default. QR sign-ups to a scheduled session are added to that session roster using the club's current default format. When the club default changes, scheduled roster entries using the previous default are migrated in place to the new default; the player entries themselves are retained.

### Court configuration

When an organiser starts a scheduled session, they select 1–6 courts and a format for each court. Clubs may restrict the available formats to singles only, doubles only, or both. Where the club is restricted to one format, the server applies that format regardless of a submitted preference.

The session stores `courtFormats` by court number (array index 0 is court 1). During the live session, the organiser can change court configuration subject to the club's allowed formats and existing live matches.

## 3. Queue order and eligible-player selection

The live organiser flow uses `buildWaitingMatches`:

1. **Find available courts.** A court is occupied if it has any match whose status is not `finished` (both `proposed` and `ongoing` matches reserve the court). Courts beyond the configured court count are not considered.
2. **Build the waiting queue.** A player is waiting when they do not appear in any proposed or ongoing match. Finished matches do not reserve players.
3. **Order waiting players.** Players are sorted by oldest `joinedAt` first. If timestamps tie, lower rating sorts first. This means queue age is the primary fairness signal; rating is only a tie-breaker in this ordering. The combination search itself does not minimise rating difference.
4. **Group by format.** Each free court uses its configured format (with a session-level fallback for older sessions). Only players whose `preferredFormat` matches that court are eligible when court preferences are configured.
5. **Spread same-format courts.** For courts sharing a format, the algorithm divides the initially sorted eligible list into court-specific preferred slices by index modulo the number of free courts of that format. It tries the court's slice first, then other eligible players, reducing the chance that the first same-format court repeatedly consumes the entire queue.
6. **Choose a lineup.** A court is left empty if there are not enough eligible players: two are required for singles and four for doubles. Only the first 14 players in the ordered eligible candidate list are searched for a lineup.
7. **Reserve selected players.** Selected players are removed from the local queue copy before the next free court is filled, so one player cannot be assigned to two newly created matches in the same pass.

This selection runs separately for each free court, in court-number order.

## 4. Singles selection

For each singles court, the algorithm considers every two-player combination from the first 14 eligible candidates. A singles pair is scored only on whether those two players played together in the recent-match set:

- A pair with no recent shared match is preferred to a pair found in the recent set.
- The combination with the fewest repeats is selected.
- If combinations tie, the first one encountered in the ordered candidate list wins; oldest queue position therefore tends to decide ties.

For repeat detection, “played together” means the two names appeared in the same match, whether they were opponents or teammates. Singles matches have no teammate pair.

## 5. Doubles selection

For each doubles court, the algorithm considers every group of four from the first 14 eligible candidates. It evaluates three distinct ways to split that group into two teams (the three unique 2-vs-2 partitions).

For each group:

- It counts the group's six player pairs that occurred together in recent matches. This includes both former opponents and former teammates.
- For each of the three team arrangements, it counts how many of the two proposed teammate pairs were previous teammates.
- The selection score is:

  ```text
  recent shared-pair count + (repeated teammate-pair count × 2)
  ```

- The lowest score wins. Repeating a teammate pairing is penalised more strongly than simply repeating a group of players; among equal scores, the first combination/arrangement encountered wins.

The algorithm does **not** balance the two doubles teams by ratings or model player skill. Queue order narrows and orders the candidates; recent pair history chooses the group and arrangement.

## 6. Recent-match guard and proposals

Recent-pair data is derived from the session's three most recently finished matches, ordered by finish time (falling back to start time). The history is not activated until at least three finished matches exist. For each of those matches:

- Every pair of players who appeared in that match is added to `playedTogether`.
- In doubles, the two actual teammate pairs are also added to `wereTeammates`.

The organiser flow creates new lineups as `proposed` matches. The organiser can inspect and edit a proposal before starting it. In some cases, a proposal is marked `awaitingNextFinish`:

- For singles, if the best available pair still repeats a recent shared pair and an eligible player is currently playing, the proposal can wait.
- For doubles, if the best group still has at least four recent shared pairs and an eligible player is currently playing, the proposal can wait.
- A waiting proposal cannot be started normally until an ongoing match finishes. The finish operation recalculates the queue and recent-pair choices. The organiser can edit/override a proposal, which clears the wait restriction.

Recent-match waiting is a heuristic intended to allow more players to rotate through and reduce stale combinations. It is not a hard guarantee that all repeats are avoided.

## 7. Starting, finishing, and replenishing courts

### Scheduled club sessions

The organiser's `/api/organiser/sessions/:id/start` endpoint:

- Loads the already-persisted scheduled-session roster.
- Preserves existing entries (including guests) and de-duplicates names case-insensitively.
- Applies valid submitted preference edits to existing roster members and appends any additional selected players.
- Sets courts and session status to active.
- Calls `buildWaitingMatches(..., proposed = true)` to produce the initial suggested lineups.

The organiser workspace refreshes session data every five seconds while viewing the session list, a session's details/setup, or the live panel. This makes QR and link sign-ups visible without reloading. The saved server roster, not the browser's stale selection, is the source of truth when the session starts.

### Live matches

- `POST /api/organiser/sessions/:id/matches/:matchId/start` changes a valid proposed lineup to ongoing after checking required positions and that the same players are not already playing elsewhere.
- `PATCH /api/organiser/sessions/:id/matches/:matchId/players` lets the organiser edit a proposed/ongoing lineup. Selected players must be in the session roster, unique in the lineup, and match the match's format.
- `POST /api/organiser/sessions/:id/matches/:matchId/finish` records integer scores and the organiser-selected winning side, updates ratings, marks the match finished, and refreshes the queue timestamps for its players. It then generates new proposals from waiting players and free courts.
- `PATCH /api/organiser/sessions/:id/courts` can regenerate proposals after a court-format update. An ongoing match prevents removing its court.

The displayed score is recorded, but the backend accepts the organiser-selected winner separately; it does not infer or enforce the winner from the entered points.

### Legacy immediate-start endpoint

There is also a legacy `POST /api/session/start` path in `session.controller.ts`. It accepts a comma-separated player-name list and creates matches immediately as `ongoing`, rather than using the scheduled club roster and organiser proposal/review flow. Its older `buildMatches` selector uses queue time and rating proximity to choose a nearby-rated partner in singles; in doubles it chooses a nearby-rated partner for the first player and then fills the opposing side from the remaining queue. This is separate from the current club-session `buildWaitingMatches` logic above.

## 8. Ratings and match history (related, but not the lineup objective)

Ratings are updated after the organiser records a result; the matchmaking selection does not use a rating-gap objective to make teams equal.

- The server uses the `glicko2` package, initialised with `tau = 0.5`, default rating `1500`, rating deviation `350`, and volatility `0.06`.
- For each result, the backend forms one Glicko-2 player from each side's average rating, deviation, and volatility, then records a win/loss between those two side-level players.
- The resulting side rating delta and new deviation/volatility are applied to each participant on that side.
- Registered users persist rating values and a match-history entry. Guests have session-level rating data only and do not receive a registered account history.

## 9. Singles vs doubles comparison

| Concern | Singles | Doubles |
|---|---|---|
| Players needed per court | 2 | 4 |
| Format eligibility | Player preference must match a singles court | Player preference must match a doubles court |
| Candidate selection | Searches pairs among up to 14 candidates | Searches groups of four among up to 14 candidates |
| Recent-play signal | Avoids a pair who recently appeared in the same match | Reduces repeated shared pairs across the four; weights repeated teammate pairs ×2 |
| Rating balancing in current club matcher | None; rating only breaks equal queue timestamps | None; rating only breaks equal queue timestamps |
| Starting state | Proposed, organiser-reviewed | Proposed, organiser-reviewed |

## 10. Application architecture overview

### Stack

- **Frontend:** React 19, TypeScript, React Router 7, Vite 7.
- **Backend:** Node.js, TypeScript, Express 5.
- **Persistence:** MongoDB accessed through Mongoose 9.
- **Authentication:** username/password with `bcryptjs`; signed JWTs via `jsonwebtoken`.
- **Ratings:** `glicko2`.
- **Workspace/build:** npm workspaces for `client` and `server`; TypeScript checking plus Vite production bundling for the client and TypeScript compilation for the server.

### Main components

```text
Browser
  └── React SPA (client/)
      ├── Auth and role-based routes
      ├── Player dashboard
      └── Organiser panel
             │ HTTP + JSON; JWT Authorization header for protected operations
             ▼
Express API (server/src/index.ts)
  ├── /api/auth       login and registration
  ├── /api/users      profile/account endpoints
  ├── /api/session    player session/match endpoints
  ├── /api/organiser  club-scoped organiser/session/match endpoints
  ├── /api/clubs      club and membership endpoints
  └── /api/session-join QR/link check-in
             │ Mongoose models and queries
             ▼
          MongoDB
```

The client sends JSON requests to the Express API. Authenticated requests carry the JWT in the `Authorization: Bearer …` header; Express middleware validates it and organiser middleware protects organiser-only routes. The API reads and writes user, club, and session documents through Mongoose. The session document embeds its roster and matches, so queue, lineup, court, score, and status changes are stored together with the session. Registered player rating/history data is stored on the user document.

In development, Vite and the server run as separate workspace processes. In production, the Express server serves the built Vite client and its SPA entry point alongside the `/api/...` endpoints.

### Code map

| Area | Main source |
|---|---|
| React route and role wiring | `client/src/App.tsx` |
| Organiser UI, polling, court controls, proposal review | `client/src/modules/organiser/OrganiserPanel.tsx` |
| Player dashboard and session updates | `client/src/modules/dashboard/Dashboard.tsx` |
| Express startup and API mounts | `server/src/index.ts` |
| Match selection, queue, scoring, Glicko-2 updates | `server/src/modules/sessions/session.controller.ts` |
| Organiser club/session/match endpoints | `server/src/modules/sessions/organiser.routes.ts` |
| Session and embedded roster/match schemas | `server/src/modules/sessions/session.model.ts` |
| Club allowed/default format schema | `server/src/modules/clubs/club.model.ts` |
| QR/link session join | `server/src/modules/sessions/session-join.routes.ts` |

## 11. Presentation takeaways

- **Queue fairness:** longest-waiting players are considered first; rating only breaks timestamp ties in the current club matcher.
- **Format safety:** singles players are matched to singles courts and doubles players to doubles courts; insufficient eligible players leave a court idle.
- **Rotation:** the matcher tries to avoid recent combinations, with a stronger penalty for repeating doubles teammates.
- **Human oversight:** lineups are proposals, not silent assignments; organisers can review and edit before a match starts.
- **Persistence:** the session roster is stored server-side. Refreshing the organiser screen or starting a scheduled session does not require guests to sign up again.
- **Architecture:** a React/TypeScript SPA communicates with an Express/TypeScript API over JSON; MongoDB persists the session state and Glicko-2 handles post-result rating updates.
