package nodelinkpb

import "testing"

func TestFrameRoundTrip(t *testing.T) {
	hb := &Heartbeat{
		AgentVersion:  "v1.2.3",
		ConfigVersion: 42,
		ConfigError:   "boom",
		Capabilities:  &AgentCapabilities{Core: "sing-box", SpeedLimit: true},
	}
	data, err := EncodeFrame(Command_HEARTBEAT, "req-1", 7, 1700000000000, hb)
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	frame, err := DecodeFrame(data)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if frame.GetCommand() != Command_HEARTBEAT {
		t.Fatalf("command = %v, want HEARTBEAT", frame.GetCommand())
	}
	if frame.GetRequestId() != "req-1" || frame.GetSeq() != 7 || frame.GetTsMs() != 1700000000000 {
		t.Fatalf("envelope mismatch: %+v", frame)
	}
	var got Heartbeat
	if err := frame.UnmarshalPayload(&got); err != nil {
		t.Fatalf("payload: %v", err)
	}
	if got.GetAgentVersion() != "v1.2.3" || got.GetConfigVersion() != 42 || got.GetConfigError() != "boom" {
		t.Fatalf("heartbeat mismatch: %+v", &got)
	}
	if got.GetCapabilities().GetCore() != "sing-box" || !got.GetCapabilities().GetSpeedLimit() {
		t.Fatalf("capabilities mismatch: %+v", got.GetCapabilities())
	}
}

func TestEncodeFrameNilPayload(t *testing.T) {
	data, err := EncodeFrame(Command_BYE, "", 0, 0, nil)
	if err != nil {
		t.Fatalf("encode nil payload: %v", err)
	}
	frame, err := DecodeFrame(data)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if frame.GetCommand() != Command_BYE || len(frame.GetPayload()) != 0 {
		t.Fatalf("unexpected frame: %+v", frame)
	}
}

func TestDecodeFrameTooLarge(t *testing.T) {
	if _, err := DecodeFrame(make([]byte, MaxFrameBytes+1)); err == nil {
		t.Fatal("expected error for oversized frame")
	}
}
