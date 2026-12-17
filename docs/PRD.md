# MAROVE — Product Requirements Document (Baseline)

- **Status:** Baseline v0.1, established in M001.1
- **Date:** 2026-12-17
- **Owners:** Product Owner / Architect
- **Related documents:** [ADR-001](ADR-001-stack.md), [Threat Model](THREAT-MODEL.md), [Engineering Ledger](ENGINEERING-LEDGER.md)

> This document records approved baseline product intent. Detailed wireframes, command-level acceptance criteria, numeric targets, and the authentication/session design have not yet been approved. Downstream work must not invent them; unresolved items are listed under Open Product Decisions.

## 1. Problem and Vision

Listening to music or watching a shared stream together is social, but remote participants usually have to coordinate playback manually. MAROVE provides shared listening rooms where a Host/DJ sets what is playing and everyone in the room stays synchronized in real time, with lightweight social interaction around the shared session.

MAROVE does not host or transmit audio itself. Playback is performed client-side by the YouTube IFrame Player, while the Go sync server coordinates room membership, authoritative playback state, and permitted interactions.

## 2. Personas and Role Definitions

| Role | Description | Baseline permission boundary |
|---|---|---|
| **Guest** | An unauthenticated visitor with no MAROVE session. | No mutating actions. May access only public discovery/read surfaces explicitly permitted by product policy. Guest WebSocket access to public rooms is not yet ratified; until then, default deny. |
| **Listener** | An authenticated participant in a room. | Can join accessible rooms, receive room state, and use listener interactions permitted by room policy (for example queue/vote/reaction features once specified). Cannot control playback, manage the room, or moderate the platform. |
| **Host/DJ** | An authenticated user who owns a room or holds an active Host/DJ grant for that room. | Can manage that specific room, control playback and queue behavior, and use room-scoped DJ controls. Authority is scoped per room and never granted from a client-supplied role claim. |
| **Platform Admin** | Trusted operator with platform-wide moderation and administration duties. | Can perform privileged user/room moderation and administrative actions through audited server-side paths. Separate from room ownership; never obtained by creating a room. |

A user may hold different roles in different rooms (for example, Host of one room and Listener in another). Platform Admin is a platform-level role, not a room-level role.

## 3. Core Synchronized Listening Flows

These flows define the baseline behavior to be refined into API/WebSocket contracts in later milestones.

1. **Start a room as Host/DJ**
   - An authenticated user creates a room and becomes its Host.
   - The Host loads an eligible YouTube item through the client-side YouTube IFrame Player and starts or updates playback.
   - The server validates authorization, records the authoritative room state, increments a revision/sequence identifier, and broadcasts the state change to subscribers.

2. **Join a room as Listener**
   - A user opens a room and receives an atomic snapshot of current state: current media identifier, playback status, server-timestamped position reference, queue state (where applicable), and current revision.
   - The client initializes its local YouTube player and aligns to the snapshot. The server, not the client, remains authoritative.

3. **Stay synchronized**
   - Playback changes (play, pause, seek, track change, skip, or mode change as later specified) are submitted as commands to the server.
   - The server rejects unauthorized or stale commands, updates state, and broadcasts a new revision to all room subscribers.
   - Clients detect drift between server-authoritative state and local player state and reconcile. The exact protocol, tolerances, and clock strategy must be specified before implementation.

4. **Interact socially**
   - Listeners receive updates and may use listener interactions permitted for the room, such as queue, voting, or reactions once those behaviors are specified.
   - Host/DJ and moderation actions are enforced server-side on every command.

5. **Reconnect and recover**
   - After a network drop, host idle timeout, or Render Free service restart, clients reconnect with bounded backoff and request a fresh snapshot rather than replaying stale predictions.
   - Because free-tier infrastructure can restart or spin down without notice, recovery from lost connections is a baseline product requirement, not an optional enhancement.

6. **Moderate and administer**
   - Platform Admin actions run through explicit privileged paths, require trusted server-side role checks, and generate immutable audit records (see [THREAT-MODEL.md](THREAT-MODEL.md)).

### Baseline synchronization invariants

- The sync server owns the authoritative room state; clients send intents, not trusted state.
- Room state carries a monotonically increasing revision so clients can discard stale or out-of-order updates.
- Late joiners and reconnecting clients always receive a full snapshot before incremental updates.
- Commands are idempotent or safely de-duplicated where retries are possible.
- Timestamps used for playback positioning are server-referenced so client clock skew does not redefine room state.

## 4. Planned Capability Areas

The following areas are in product scope; their detailed rules and acceptance criteria will be approved in subsequent milestones:

- Account sign-in and session management (provider/session model TBD).
- Room creation, discovery/access policy, and room lifecycle.
- Client-side YouTube IFrame playback integration.
- Authoritative playback state and real-time synchronization.
- Shared queue and listener social interactions to the extent approved for the release.
- Host/DJ room controls and per-room DJ grants.
- Listener safety controls and Platform Admin moderation.
- Reconnection, snapshot recovery, and graceful handling of free-tier restarts.

## 5. Non-Goals

- Paid hosting tiers, paid realtime infrastructure, or paid SLAs in the baseline product.
- Native mobile or desktop applications.
- Hosting, recording, downloading, extracting, or re-streaming YouTube audio/video, or bypassing advertisements, DRM, or embed restrictions.
- Replacing the YouTube player with a custom media pipeline.
- Offline listening or peer-to-peer audio distribution.
- Enterprise-scale guarantees or multi-region high availability on free tiers.
- Production application code in M001.1; that milestone is baseline-only.

## 6. Free-Tier Constraints

MAROVE must remain deployable on ₹0 tiers: Vercel Hobby (web), Render Free (sync server), Supabase Free PostgreSQL (database), and the client-side YouTube IFrame Player.

Product behavior must account for these constraints:

- **Render Free:** services may spin down when idle, restart without notice, and drop long-lived WebSocket connections. Clients must reconnect and resynchronize; the server must not assume in-memory room state is permanent or always available.
- **Supabase Free:** compute/storage/egress/connection limits and inactivity behavior apply. Exact quotas can change and must be re-verified at implementation and deployment time. Schema design and migration plans must avoid unnecessary polling and connection sprawl.
- **Vercel Hobby:** usage limits and Vercel's Hobby fair-use terms apply. The app must avoid wasteful client/server churn.
- **No paid SLA:** the system is best-effort. No numeric uptime, latency, or concurrency targets have been approved yet.

## 7. YouTube IFrame Player API Limitations

The audio engine is the client-side YouTube IFrame Player API. Product expectations must respect the following limitations:

- **Embeddability:** videos may disallow embedding, be age-restricted, region-restricted, removed, or otherwise unplayable in an iframe. The product needs a clear unavailable state and Host recovery path.
- **Third-party control:** playback UI, ads, buffering, quality, and availability are controlled by YouTube and the viewer's network/device. MAROVE cannot guarantee frame-accurate playback across clients.
- **Autoplay policies:** browsers restrict autoplay with sound. Joining a room may require a user gesture before the player can begin audible playback.
- **Clock/player differences:** the IFrame API reports player state asynchronously; drift correction must allow tolerance and avoid audible glitching or endless seek loops.
- **Quota and terms:** YouTube API policies, embed rules, and quotas can change. MAROVE must not circumvent restrictions or download/extract media. If YouTube Data API search is added later, its quota is a separate constraint.
- **Client dependency:** playback requires a supported browser with access to YouTube. The sync server remains authoritative for room state even when an individual player is buffering or unavailable.

## 8. Success Measures (Unapproved; Targets TBD)

No numeric metrics have been approved. Candidate measurement areas for a later product decision are:

- How quickly and reliably listeners converge on the Host/DJ's playback state after join, command, or reconnect.
- Reconnect recovery success after normal network drops and Render Free restarts.
- Reliability of room commands under concurrent listeners.
- Moderation/audit completeness for privileged actions.

Numeric targets must be set only after baseline implementation measurements exist.

## 9. Open Product Decisions

- Authentication provider and session model, including Guest versus Listener conversion.
- Whether guests may read public rooms and whether guest WebSocket access is allowed.
- Room privacy, discovery, and invitation model.
- Exact queue, voting, reaction, and DJ-grant semantics.
- Sync protocol details: clock synchronization, drift tolerance, command idempotency, and conflict rules.
- Platform Admin capabilities, audit retention, and break-glass process.
- Privacy/data-retention requirements and licensing.
- Any numeric performance, capacity, or reliability targets.
