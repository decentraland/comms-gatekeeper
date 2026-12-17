# Cast media relay

Gatekeeper issues viewers a hidden, subscribe-only token for a separate LiveKit room named
`cast-view:<place-id>:<access-id>`. A viewer uses the authenticated wallet as its LiveKit
identity so platform moderation can find the participant. A second connection with the same
wallet to the same broadcast replaces the first.

The supervisor checks active audience rooms every five seconds. It reads the current stream
record and the resolved place, then checks World visibility directly against Worlds. Only
unrestricted Worlds qualify. The owner, scene administrators, and authorized members of a
private World have no exception. A failed policy lookup stops the local relay. A change to
private closes the audience room on the next successful check. Visibility changes are
therefore subject to polling and network delay. The process exits after 15 seconds without
renewal or immediately when the parent closes its input.

The supervisor provides two narrowly scoped JWTs over stdin. The source connection can only
subscribe. The output connection can only publish media. The relay accepts browser streamers
and presentation bots with identities minted for the active access ID, plus the exact LiveKit
ingress identity verified for the stored ingress and source room. It copies RTP payloads
without decoding them. Player media, participant metadata, chat, presentation control packets
and scene data are excluded. An ordinary scene participant promoted in room metadata is not a
Cast publisher.

## Rollout

1. Deploy Worlds with support for `include_owner=false` and `owner_included: false` (#569).
   Without the marker Gatekeeper rejects all World viewing.
2. Use the Gatekeeper image with the bundled Linux executable. The Dockerfile sets
   `CAST_RELAY_BIN=/usr/local/bin/cast-relay`. Without it the supervisor stays disabled and
   isolated rooms have no media. Allow outbound WebRTC and signaling to the production LiveKit
   endpoint. Verify CPU, bandwidth, child process limits and connectivity in staging before rollout.
3. Drain previous Gatekeeper tasks. Disconnect legacy `watch:` sessions from scene rooms and
   account for previously issued scene JWTs until they expire. Browser streamers and bots
   connected before the update must refresh credentials and reconnect for relay eligibility.
4. Verify public playback, OBS, reconnection, access revocation, and private-World refusal in
   staging. When rolling back, keep the watcher endpoint disabled if the old version would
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
