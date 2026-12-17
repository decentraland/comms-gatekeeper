package main

import (
	"context"
	"encoding/json"
	"github.com/livekit/protocol/livekit"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/livekit/protocol/auth"
	lk "github.com/livekit/server-sdk-go/v2"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

func TestSelectPublishers(t *testing.T) {
	c := config{AccessID: "current", Ingress: "obs"}
	for _, tc := range []struct {
		id   string
		kind lk.ParticipantKind
		want bool
	}{
		{"stream:current:" + uuid.NewString(), lk.ParticipantStandard, true},
		{"presentation-bot:current:" + uuid.NewString(), lk.ParticipantStandard, true},
		{"stream:old:" + uuid.NewString(), lk.ParticipantStandard, false},
		{"stream:current:invalid", lk.ParticipantStandard, false},
		{"0x1234", lk.ParticipantStandard, false},
		{"authoritative-server", lk.ParticipantStandard, false},
		{"obs", lk.ParticipantStandard, false},
		{"obs", lk.ParticipantIngress, true},
		{"other", lk.ParticipantIngress, false},
	} {
		if c.allowed(tc.id, tc.kind) != tc.want {
			t.Errorf("unexpected decision for %s", tc.id)
		}
	}
}

// Opt in only against a local LiveKit development server.
func TestLocalBroadcast(t *testing.T) {
	binary := os.Getenv("TEST_RELAY_BIN")
	if binary == "" {
		t.Skip("set TEST_RELAY_BIN to exercise local LiveKit")
	}
	url := "ws://127.0.0.1:17880"
	source, audience := uuid.NewString(), uuid.NewString()
	mint := func(room, id string, publish, subscribe, hidden bool) string {
		grant := &auth.VideoGrant{Room: room, RoomJoin: true, Hidden: hidden}
		grant.SetCanPublish(publish)
		grant.SetCanPublishData(false)
		grant.SetCanSubscribe(subscribe)
		token, err := auth.NewAccessToken("devkey", "secret").SetIdentity(id).SetVideoGrant(grant).ToJWT()
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	join := func(token string, cb *lk.RoomCallback) *lk.Room {
		r, err := lk.ConnectToRoomWithToken(url, token, cb)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(r.Disconnect)
		return r
	}
	video := make(chan struct{}, 1)
	got := make(chan byte, 1000)
	cb := lk.NewRoomCallback()
	cb.OnTrackSubscribed = func(track *webrtc.TrackRemote, _ *lk.RemoteTrackPublication, _ *lk.RemoteParticipant) {
		go func() {
			for {
				packet, _, err := track.ReadRTP()
				if err != nil {
					return
				}
				if len(packet.Payload) > 0 {
					if track.Kind() == webrtc.RTPCodecTypeVideo {
						select {
						case video <- struct{}{}:
						default:
						}
					} else {
						got <- packet.Payload[0]
					}
				}
			}
		}()
	}
	watcher := join(mint(audience, "watcher", false, true, true), cb)
	client := lk.NewRoomServiceClient("http://127.0.0.1:17880", "devkey", "secret")
	result, err := client.ListParticipants(context.Background(), &livekit.ListParticipantsRequest{Room: audience})
	if err != nil || len(result.Participants) != 1 || result.Participants[0].Permission.CanPublishData {
		t.Fatalf("watcher permissions or discovery failed: %v", err)
	}
	received := make(chan struct{}, 1)
	monitorCB := lk.NewRoomCallback()
	monitorCB.OnDataPacket = func(lk.DataPacket, lk.DataReceiveParams) {
		select {
		case received <- struct{}{}:
		default:
		}
	}
	join(mint(audience, "monitor", false, true, true), monitorCB)
	publish := func(id string, marker byte) *lk.Room {
		r := join(mint(source, id, true, false, false), lk.NewRoomCallback())
		track, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, uuid.NewString(), "audio")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = r.LocalParticipant.PublishTrack(track, nil); err != nil {
			t.Fatal(err)
		}
		done := make(chan struct{})
		t.Cleanup(func() { close(done) })
		go func() {
			ticker := time.NewTicker(20 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-done:
					return
				case <-ticker.C:
					_ = track.WriteSample(media.Sample{Data: []byte{marker, 255, 254}, Duration: 20 * time.Millisecond})
				}
			}
		}()
		return r
	}
	publish("player", 0xf0)
	streamer := publish("stream:current:"+uuid.NewString(), 0xf8)
	cmd := exec.Command(binary)
	pipe, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pipe.Close(); cmd.Wait() })
	if err = json.NewEncoder(pipe).Encode(config{URL: url, Reader: mint(source, "reader", false, true, true), Publisher: mint(audience, "relay", true, false, false), AccessID: "current"}); err != nil {
		t.Fatal(err)
	}
	// A presentation joining an already connected session must also reach the audience.
	bot := join(mint(source, "presentation-bot:current:"+uuid.NewString(), true, false, false), lk.NewRoomCallback())
	screen, err := webrtc.NewTrackLocalStaticSample(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}, uuid.NewString(), "screen")
	if err != nil {
		t.Fatal(err)
	}
	slides, err := bot.LocalParticipant.PublishTrack(screen, &lk.TrackPublicationOptions{Source: livekit.TrackSource_SCREEN_SHARE, VideoWidth: 16, VideoHeight: 16})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.After(10 * time.Second)
	for n := 0; n < 75; n++ {
		select {
		case <-received:
			t.Fatal("a watcher published a data packet")
		case marker := <-got:
			if n == 0 || n == 30 {
				_ = watcher.LocalParticipant.PublishData([]byte("test"))
			}
			if err = screen.WriteSample(media.Sample{Data: []byte{0x10, 0, 0, 0x9d, 1, 0x2a, 16, 0, 16, 0}, Duration: 20 * time.Millisecond}); err != nil {
				t.Fatal(err)
			}
			if marker != 0xf8 {
				t.Fatal("player audio in audience")
			}
		case <-deadline:
			t.Fatalf("received only %d broadcast packets", n)
		}
	}
	select {
	case <-video:
	case <-deadline:
		t.Fatal("presentation video missing")
	}
	if peers := watcher.GetRemoteParticipants(); len(peers) != 1 || peers[0].Identity() != "relay" {
		t.Fatal("unexpected audience participants")
	}

	for _, muted := range []bool{true, false} {
		slides.SetMuted(muted)
		deadline := time.Now().Add(3 * time.Second)
		for {
			matched := false
			for _, peer := range watcher.GetRemoteParticipants() {
				for _, track := range peer.TrackPublications() {
					if track.Source() == livekit.TrackSource_SCREEN_SHARE {
						matched = track.IsMuted() == muted
					} else if track.IsMuted() {
						t.Fatal("muting slides affected the streamer's audio")
					}
				}
			}
			if matched {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("audience did not see muted=%t", muted)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	streamer.Disconnect()
	waitUntil := time.Now().Add(3 * time.Second)
	for time.Now().Before(waitUntil) {
		peers := watcher.GetRemoteParticipants()
		if len(peers) == 1 && len(peers[0].TrackPublications()) == 1 && peers[0].TrackPublications()[0].Source() == livekit.TrackSource_SCREEN_SHARE {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	peers := watcher.GetRemoteParticipants()
	if len(peers) != 1 || len(peers[0].TrackPublications()) != 1 || peers[0].TrackPublications()[0].Source() != livekit.TrackSource_SCREEN_SHARE {
		t.Fatal("departed streamer track still present or slides missing")
	}
	pipe.Close()
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	result, err = client.ListParticipants(context.Background(), &livekit.ListParticipantsRequest{Room: audience})
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range result.Participants {
		if p.Identity == "relay" {
			t.Fatal("publisher remained after EOF")
		}
	}
}
