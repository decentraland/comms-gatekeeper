# Cast media relay

Gatekeeper issues viewers a hidden, subscribe-only token for a separate LiveKit room named
`cast-view:<place-id>:<access-id>`. A viewer uses the authenticated wallet as its LiveKit
identity so platform moderation can find the participant. A second connection with the same
wallet to the same broadcast replaces the first.

The supervisor checks active audience rooms every five seconds. It reads the current stream
record and the resolved place, then checks World visibility directly against Worlds. Only
unrestricted Worlds qualify. The owner, scene administrators, and authorized members of a
private World have no exception. A failed or slow room check withholds renewal. A change to
private closes the audience room on the next successful check. Visibility changes are
therefore subject to polling and network delay. The process exits after 15 seconds without
renewal or immediately when the parent closes its input.

Confirmed bans and deny-list matches trigger removal and token revocation. A failed lookup
leaves the viewer connected without counting them toward renewal. If another viewer passes,
the room continues streaming. If nobody passes during an outage, the supervisor withholds
renewal and the 15-second watchdog stops the relay unless verification recovers.

The supervisor provides two narrowly scoped JWTs over stdin. The source connection can only
subscribe. The output connection publishes media and updates its own heartbeat attribute. The relay accepts browser streamers
and presentation bots with identities minted for the active access ID, plus the exact LiveKit
ingress identity verified for the stored ingress and source room. It copies RTP payloads
without decoding them. Player media, participant metadata, chat, presentation control packets
and scene data are excluded. An ordinary scene participant promoted in room metadata is not a
Cast publisher.

Each task runs up to `CAST_MAX_RELAYS` children (default 8). Additional rooms wait for
capacity on any replica. The supervisor retries failed starts after 30 seconds and logs an
error if the executable is unconfigured. Monitor `dcl_cast_relays_active`,
`dcl_cast_relay_spawns_total` and `dcl_cast_relay_exits_total`. Exit codes identify invalid
configuration (2), renewal timeout (3), disconnection (4), connection failure (5),
subscription failure (6), media failure (7) and shutdown timeout (9).

On SIGTERM or input closure the child disconnects both sessions. Other replicas skip a
publisher with a recent heartbeat and can replace it after 15 seconds of silence.

## Rollout

1. Deploy Worlds with support for `include_owner=false` and `owner_included: false` (#569).
   Without the marker Gatekeeper rejects all World viewing.
2. Deploy [the Cast viewer update](https://github.com/decentraland/dcl-one/pull/4980).
   Use the Gatekeeper image with the bundled Linux executable. The Dockerfile sets
   `CAST_RELAY_BIN=/usr/local/bin/cast-relay`. Without it the supervisor stays disabled and
   isolated rooms have no media. Allow outbound WebRTC and signaling to the production LiveKit
   endpoint. Verify CPU, bandwidth, child process limits and connectivity in staging before rollout.
3. Drain previous Gatekeeper tasks. Disconnect legacy `watch:` sessions from scene rooms and
   account for previously issued scene JWTs until they expire. Browser streamers and bots
   connected before the update must refresh credentials and reconnect for relay eligibility.
4. Verify public playback, OBS, reconnection, access revocation, and private-World refusal in
   staging. Under concurrent load, measure the signaling traffic from five-second heartbeat
   updates to hidden viewers. Simulate LiveKit failover and measure playback recovery with
   the 30-second retry delay on the affected replica.
5. When rolling back, keep the watcher endpoint disabled if the old version would
   restore scene-room credentials.

## Local checks

From this directory, run `go test ./...` for publisher selection. For the opt-in media test,
start a local development server in a separate terminal.

```sh
livekit-server --dev --bind 127.0.0.1 --node-ip 127.0.0.1 --port 17880
```

```sh
go build -o /tmp/cast-relay .
TEST_RELAY_BIN=/tmp/cast-relay go test -count=1 -v ./...
```

The test sends synthetic Opus and VP8 packets, checks that player audio stays in the source
room, and checks that a second viewer cannot receive data published by the first.
