// One supervised process per active broadcast. Only RTP crosses the room boundary.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/livekit/protocol/livekit"
	lk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/rtcp"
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

// Only the top-level process exits. Returning from run disconnects both rooms first.
func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer cancel()
	done, finish := context.WithCancelCause(context.Background())
	stop := func(code int) { finish(exitCode(code)) }
	go func() { <-ctx.Done(); stop(0) }()
	finished := make(chan int, 1)
	go func() { finished <- run(done, stop) }()
	select {
	case code := <-finished:
		os.Exit(code)
	case <-done.Done():
		select {
		case result := <-finished:
			os.Exit(result)
		case <-time.After(3 * time.Second):
			os.Exit(9)
		}
	}
}

type exitCode int

func (exitCode) Error() string { return "relay stopped" }

func run(done context.Context, stop func(int)) int {
	in := bufio.NewScanner(os.Stdin)
	var c config
	if !in.Scan() || json.Unmarshal(in.Bytes(), &c) != nil {
		return 2
	}
	timeout := time.AfterFunc(15*time.Second, func() { stop(3) })
	defer timeout.Stop()
	go func() {
		for in.Scan() {
			if in.Text() != "renew" {
				break
			}
			timeout.Reset(15 * time.Second)
		}
		stop(0)
	}()
	outputCB := lk.NewRoomCallback()
	outputCB.OnDisconnected = func() { stop(4) }
	output, err := lk.ConnectToRoomWithToken(c.URL, c.Publisher, outputCB, lk.WithAutoSubscribe(false))
	if err != nil {
		stop(5)
		return 5
	}
	defer output.Disconnect()
	if done.Err() != nil {
		return int(context.Cause(done).(exitCode))
	}

	cb := lk.NewRoomCallback()
	var muteMu sync.Mutex
	outputs := make(map[lk.TrackPublication]*lk.LocalTrackPublication)
	mirrorMute := func(pub lk.TrackPublication, _ lk.Participant) {
		muteMu.Lock()
		defer muteMu.Unlock()
		if local := outputs[pub]; local != nil {
			local.SetMuted(pub.IsMuted())
		}
	}
	cb.OnTrackMuted = mirrorMute
	cb.OnTrackUnmuted = mirrorMute
	// Serialize registration with mute events so changes during PublishTrack aren't lost.
	register := func(pub lk.TrackPublication, local *lk.LocalTrackPublication) func() {
		muteMu.Lock()
		outputs[pub] = local
		local.SetMuted(pub.IsMuted())
		muteMu.Unlock()
		return func() {
			muteMu.Lock()
			if outputs[pub] == local {
				delete(outputs, pub)
			}
			muteMu.Unlock()
		}
	}
	cb.OnDisconnected = func() { stop(4) }
	subscribe := func(pub *lk.RemoteTrackPublication, p *lk.RemoteParticipant) {
		if c.allowed(p.Identity(), p.Kind()) {
			if err := pub.SetSubscribed(true); err != nil {
				stop(6)
			}
		}
	}
	cb.OnTrackPublished = subscribe
	cb.OnTrackSubscribed = func(t *webrtc.TrackRemote, pub *lk.RemoteTrackPublication, p *lk.RemoteParticipant) {
		if c.allowed(p.Identity(), p.Kind()) {
			go forward(output, t, pub, p, register, func() { stop(7) })
		}
	}
	source, err := lk.ConnectToRoomWithToken(c.URL, c.Reader, cb, lk.WithAutoSubscribe(false))
	if err != nil {
		stop(5)
		return 5
	}
	defer source.Disconnect()
	for _, p := range source.GetRemoteParticipants() {
		for _, pub := range p.TrackPublications() {
			subscribe(pub.(*lk.RemoteTrackPublication), p)
		}
	}
	heartbeat := time.NewTicker(5 * time.Second)
	defer heartbeat.Stop()
	for {
		output.LocalParticipant.SetAttributes(map[string]string{"relayHeartbeat": strconv.FormatInt(time.Now().UnixMilli(), 10)})
		select {
		case <-done.Done():
			return int(context.Cause(done).(exitCode))
		case <-heartbeat.C:
		}
	}
}

func forward(output *lk.Room, t *webrtc.TrackRemote, pub *lk.RemoteTrackPublication, p *lk.RemoteParticipant, register func(lk.TrackPublication, *lk.LocalTrackPublication) func(), stop func()) {
	track, err := lk.NewLocalTrack(t.Codec().RTPCodecCapability, lk.WithRTCPHandler(func(packet rtcp.Packet) {
		switch packet.(type) {
		case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
			p.WritePLI(t.SSRC())
		}
	}))
	if err != nil {
		stop()
		return
	}
	defer track.Close()
	info := pub.TrackInfo()
	opts := &lk.TrackPublicationOptions{Source: pub.Source(), VideoWidth: int(info.GetWidth()), VideoHeight: int(info.GetHeight())}
	if t.Kind() == webrtc.RTPCodecTypeVideo && strings.HasPrefix(p.Identity(), "presentation-bot:") {
		opts.Source = livekit.TrackSource_SCREEN_SHARE
	}
	local, err := output.LocalParticipant.PublishTrack(track, opts)
	if err != nil {
		stop()
		return
	}
	defer output.LocalParticipant.UnpublishTrack(local.SID())
	unregister := register(pub, local)
	defer unregister()
	if t.Kind() == webrtc.RTPCodecTypeVideo {
		p.WritePLI(t.SSRC())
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
		if track.WriteRTP(packet, nil) != nil {
			stop()
			return
		}
	}
}
