// One supervised process per active broadcast. Only RTP crosses the room boundary.
package main

import (
	"bufio"
	"encoding/json"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/livekit/protocol/livekit"
	lk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
)

type config struct {
	URL, Reader, Publisher, AccessID, Ingress string
}

// Only server-minted identities qualify. Participant metadata and display names
// are client-controlled and must never select tracks for a public broadcast.
func (c config) allowed(identity string, kind lk.ParticipantKind) bool {
	if kind == lk.ParticipantIngress {
		return c.Ingress != "" && identity == c.Ingress
	}
	if c.AccessID == "" || kind != lk.ParticipantStandard {
		return false
	}
	for _, role := range []string{"stream", "presentation-bot"} {
		suffix, ok := strings.CutPrefix(identity, role+":"+c.AccessID+":")
		if ok && len(suffix) == 36 && uuid.Validate(suffix) == nil {
			return true
		}
	}
	return false
}

// Closing stdin or losing policy renewals stops forwarding even if the parent stalls.
func supervise(in *bufio.Scanner) {
	timeout := time.AfterFunc(15*time.Second, func() { os.Exit(1) })
	for in.Scan() {
		if in.Text() != "renew" {
			break
		}
		timeout.Reset(15 * time.Second)
	}
	os.Exit(0)
}

func main() {
	in := bufio.NewScanner(os.Stdin)
	var c config
	if !in.Scan() || json.Unmarshal(in.Bytes(), &c) != nil {
		os.Exit(1)
	}
	go supervise(in)
	done := make(chan struct{}, 1)
	stop := func() {
		select {
		case done <- struct{}{}:
		default:
		}
	}
	outputCB := lk.NewRoomCallback()
	outputCB.OnDisconnected = stop
	output, err := lk.ConnectToRoomWithToken(c.URL, c.Publisher, outputCB, lk.WithAutoSubscribe(false))
	if err != nil {
		os.Exit(1)
	}
	defer output.Disconnect()

	cb := lk.NewRoomCallback()
	cb.OnDisconnected = stop
	subscribe := func(pub *lk.RemoteTrackPublication, p *lk.RemoteParticipant) {
		if c.allowed(p.Identity(), p.Kind()) {
			if err := pub.SetSubscribed(true); err != nil {
				stop()
			}
		}
	}
	cb.OnTrackPublished = subscribe
	cb.OnTrackSubscribed = func(t *webrtc.TrackRemote, pub *lk.RemoteTrackPublication, p *lk.RemoteParticipant) {
		if c.allowed(p.Identity(), p.Kind()) {
			go forward(output, t, pub, p, stop)
		}
	}
	source, err := lk.ConnectToRoomWithToken(c.URL, c.Reader, cb, lk.WithAutoSubscribe(false))
	if err != nil {
		return
	}
	defer source.Disconnect()
	for _, p := range source.GetRemoteParticipants() {
		for _, pub := range p.TrackPublications() {
			subscribe(pub.(*lk.RemoteTrackPublication), p)
		}
	}
	<-done
}

func forward(output *lk.Room, t *webrtc.TrackRemote, pub *lk.RemoteTrackPublication, p *lk.RemoteParticipant, stop func()) {
	id := uuid.NewString()
	track, err := webrtc.NewTrackLocalStaticRTP(t.Codec().RTPCodecCapability, id, id)
	if err != nil {
		stop()
		return
	}
	info := pub.TrackInfo()
	opts := &lk.TrackPublicationOptions{Source: pub.Source(), VideoWidth: int(info.GetWidth()), VideoHeight: int(info.GetHeight())}
	local, err := output.LocalParticipant.PublishTrack(track, opts)
	if err != nil {
		stop()
		return
	}
	defer output.LocalParticipant.UnpublishTrack(local.SID())
	if pub.Source() == livekit.TrackSource_CAMERA || pub.Source() == livekit.TrackSource_SCREEN_SHARE {
		// A viewer joining mid-stream needs a keyframe from the original publisher.
		finished := make(chan struct{})
		defer close(finished)
		go func() {
			ticker := time.NewTicker(3 * time.Second)
			defer ticker.Stop()
			for {
				p.WritePLI(t.SSRC())
				select {
				case <-finished:
					return
				case <-ticker.C:
				}
			}
		}()
	}
	for {
		packet, _, err := t.ReadRTP()
		if err != nil {
			return
		}
		// Extensions are negotiated per connection (e.g. audio level, MID and transport CC).
		packet.Extension = false
		packet.Extensions = nil
		packet.CSRC = nil
		if track.WriteRTP(packet) != nil {
			stop()
			return
		}
	}
}
