package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/adapter/outbound"
	"github.com/sagernet/sing/common/json/badoption"
	M "github.com/sagernet/sing/common/metadata"
)

type testGroupNode struct {
	outbound.Adapter
	fail  atomic.Bool
	calls atomic.Int32
}

func (n *testGroupNode) DialContext(ctx context.Context, network string, address M.Socksaddr) (net.Conn, error) {
	n.calls.Add(1)
	if n.fail.Load() {
		return nil, errors.New("offline")
	}
	return (&net.Dialer{}).DialContext(ctx, network, address.String())
}
func (n *testGroupNode) ListenPacket(context.Context, M.Socksaddr) (net.PacketConn, error) {
	if n.fail.Load() {
		return nil, errors.New("offline")
	}
	return net.ListenPacket("udp", "127.0.0.1:0")
}
func groupFixture(t *testing.T, kind, strategy string) (*compatGroup, *testGroupNode, *testGroupNode) {
	t.Helper()
	g, err := newCompatGroup(context.Background(), kind, "test", compatGroupOptions{Outbounds: []string{"a", "b"}, Strategy: strategy, Timeout: badoption.Duration(100 * time.Millisecond)})
	if err != nil {
		t.Fatal(err)
	}
	a := &testGroupNode{Adapter: outbound.NewAdapter("direct", "a", []string{"tcp", "udp"}, nil)}
	b := &testGroupNode{Adapter: outbound.NewAdapter("direct", "b", []string{"tcp", "udp"}, nil)}
	g.members = []adapter.Outbound{a, b}
	return g, a, b
}
func TestFallbackUsesOrderAndRecoversPreferredNode(t *testing.T) {
	g, a, b := groupFixture(t, "clash-fallback", "")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	defer server.Close()
	g.options.URL = server.URL
	g.options.ExpectedStatus = "204"
	a.fail.Store(true)
	g.checkHealth(context.Background())
	if g.candidates(context.Background(), "tcp", M.Socksaddr{})[0].Tag() != "b" {
		t.Fatal("must skip failed preferred node")
	}
	conn, err := g.DialContext(context.Background(), "tcp", M.ParseSocksaddr(server.Listener.Addr().String()))
	if err != nil {
		t.Fatal(err)
	}
	conn.Close()
	if b.calls.Load() < 2 {
		t.Fatal("fallback did not dial b")
	}
	a.fail.Store(false)
	g.checkHealth(context.Background())
	if g.candidates(context.Background(), "tcp", M.Socksaddr{})[0].Tag() != "a" {
		t.Fatal("must fail back to preferred node, regardless of latency")
	}
	a.fail.Store(true)
	b.fail.Store(true)
	if conn, err := g.DialContext(context.Background(), "tcp", M.ParseSocksaddr(server.Listener.Addr().String())); err == nil {
		conn.Close()
		t.Fatal("must not silently use direct when all candidates fail")
	}
}
func TestLoadBalanceStrategiesAndFailedMembers(t *testing.T) {
	destination := M.ParseSocksaddr("www.example.com:443")
	g, _, _ := groupFixture(t, "clash-load-balance", "round-robin")
	for _, want := range []string{"a", "b", "a", "b"} {
		if got := g.candidates(context.Background(), "tcp", destination)[0].Tag(); got != want {
			t.Fatalf("got %s want %s", got, want)
		}
	}
	g.mark("a", true)
	for i := 0; i < 3; i++ {
		if g.candidates(context.Background(), "tcp", destination)[0].Tag() != "b" {
			t.Fatal("selected dead node")
		}
	}
	for _, strategy := range []string{"consistent-hashing", "sticky-sessions"} {
		g, _, _ = groupFixture(t, "clash-load-balance", strategy)
		ctx := adapter.WithContext(context.Background(), &adapter.InboundContext{Source: M.ParseSocksaddr("192.0.2.1:1234")})
		first := g.candidates(ctx, "tcp", destination)[0].Tag()
		for i := 0; i < 10; i++ {
			if g.candidates(ctx, "tcp", M.ParseSocksaddr("api.example.com:80"))[0].Tag() != first {
				t.Fatal("same registrable domain lost affinity")
			}
		}
		g.mark(first, true)
		if g.candidates(ctx, "tcp", destination)[0].Tag() == first {
			t.Fatal("sticky session kept dead node")
		}
	}
}
func TestGroupHealthStatusAndCancellation(t *testing.T) {
	for _, pattern := range []string{"204", "200-299", "200/204", "*"} {
		ok, err := statusMatches(pattern, 204)
		if err != nil || !ok {
			t.Fatal(pattern)
		}
	}
	if ok, _ := statusMatches("204", 500); ok {
		t.Fatal("false healthy")
	}
	for _, pattern := range []string{"abc", "600", "204-200", "200-300-400"} {
		if _, err := statusMatches(pattern, 204); err == nil {
			t.Fatal(pattern)
		}
	}
	g, _, _ := groupFixture(t, "clash-fallback", "")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
	defer server.Close()
	g.options.URL = server.URL
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	start := time.Now()
	g.checkHealth(ctx)
	if time.Since(start) > time.Second {
		t.Fatal("cancelled health check blocked shutdown")
	}
}
func TestGroupUDPAndOptions(t *testing.T) {
	g, _, _ := groupFixture(t, "clash-load-balance", "round-robin")
	conn, err := g.ListenPacket(context.Background(), M.ParseSocksaddr("127.0.0.1:9"))
	if err != nil {
		t.Fatal(err)
	}
	conn.Close()
	g.options.DisableUDP = true
	if _, err = g.ListenPacket(context.Background(), M.Socksaddr{}); err == nil {
		t.Fatal("UDP should be disabled")
	}
	for _, options := range []compatGroupOptions{{}, {Outbounds: []string{"self"}}, {Outbounds: []string{"a", "a"}}, {Outbounds: []string{"a"}, Strategy: "invalid"}, {Outbounds: []string{"a"}, ExpectedStatus: "bad"}} {
		if _, err := newCompatGroup(context.Background(), "clash-fallback", "self", options); err == nil {
			t.Fatal("invalid options accepted")
		}
	}
}
func TestCoreAcceptsCompatGroups(t *testing.T) {
	path := writeConfig(t, `{"outbounds":[{"type":"direct","tag":"a"},{"type":"clash-fallback","tag":"fb","outbounds":["a"]},{"type":"clash-load-balance","tag":"lb","outbounds":["fb","a"],"strategy":"round-robin"}]}`)
	if err := check(path); err != nil {
		t.Fatal(err)
	}
}

func TestURLTestHonorsZeroToleranceAndRetainsHealthySelection(t *testing.T) {
	g, _, _ := groupFixture(t, "clash-url-test", "")
	g.delays["a"], g.delays["b"] = 100*time.Millisecond, 110*time.Millisecond
	pick := func() string { return g.candidates(context.Background(), "tcp", M.Socksaddr{})[0].Tag() }
	if pick() != "a" {
		t.Fatal("must select faster node")
	}
	g.delays["b"] = 99 * time.Millisecond
	if pick() != "b" {
		t.Fatal("zero tolerance must switch for a 1ms improvement")
	}
	g.options.Tolerance = 50
	g.delays["a"] = 80 * time.Millisecond
	if pick() != "b" {
		t.Fatal("must retain selected node within tolerance")
	}
	g.mark("b", true)
	if pick() != "a" {
		t.Fatal("failed selection must not be retained")
	}
}
