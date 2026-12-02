package main

import (
	"context"
	"errors"
	"net/netip"
	"testing"

	"github.com/sagernet/sing-box/adapter"
	M "github.com/sagernet/sing/common/metadata"
)

func TestClashResolveFailureContinuesAndSuccessFeedsLaterIPRules(t *testing.T) {
	for _, fails := range []bool{false, true} {
		calls := 0
		r := &clashResolveRule{ctx: context.Background(), lookup: func(ctx context.Context, domain string, options adapter.DNSQueryOptions) ([]netip.Addr, error) {
			calls++
			if _, ok := ctx.Deadline(); !ok {
				t.Fatal("lookup must have deadline")
			}
			if domain != "fixture.test" {
				t.Fatal(domain)
			}
			if fails {
				return nil, errors.New("NXDOMAIN")
			}
			return []netip.Addr{netip.MustParseAddr("10.0.0.8")}, nil
		}}
		metadata := adapter.InboundContext{Destination: M.ParseSocksaddr("fixture.test:443")}
		if r.Match(&metadata) {
			t.Fatal("resolve must not terminate routing")
		}
		if calls != 1 {
			t.Fatal(calls)
		}
		if fails && len(metadata.DestinationAddresses) != 0 {
			t.Fatal("failure must not invent an IP")
		}
		if !fails {
			if len(metadata.DestinationAddresses) != 1 {
				t.Fatal("IP conditions lost the answer")
			}
			r.Match(&metadata)
			if calls != 1 {
				t.Fatal("existing addresses must not trigger lookup")
			}
		}
		metadata.Destination = M.ParseSocksaddr("127.0.0.1:443")
		r.Match(&metadata)
		if calls != 1 {
			t.Fatal("literal IP must not trigger lookup")
		}
	}
}
func TestClashResolveScopeAndMarkerValidation(t *testing.T) {
	instance, cancel, err := create(writeConfig(t, `{"outbounds":[{"type":"direct","tag":"direct"}],"route":{"rules":[{"action":"resolve"},{"inbound":["clashnova-clash-resolve"],"action":"resolve"}]}}`))
	if err != nil {
		t.Fatal(err)
	}
	defer cancel()
	defer instance.Close()
	rules := instance.Router().Rules()
	if _, ok := rules[0].(*clashResolveRule); ok {
		t.Fatal("native resolve was changed")
	}
	if _, ok := rules[1].(*clashResolveRule); !ok {
		t.Fatal("Clash marker was not installed")
	}
	if err := check(writeConfig(t, `{"outbounds":[{"type":"direct","tag":"direct"}],"route":{"rules":[{"inbound":["clashnova-clash-resolve"],"action":"resolve","domain":["scoped.test"]}]}}`)); err == nil {
		t.Fatal("invalid marker must not silently drop conditions")
	}
}
func TestClashResolveCancelsWithCore(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := &clashResolveRule{ctx: ctx, lookup: func(ctx context.Context, _ string, _ adapter.DNSQueryOptions) ([]netip.Addr, error) {
		if !errors.Is(ctx.Err(), context.Canceled) {
			t.Fatal("core cancellation lost")
		}
		return nil, ctx.Err()
	}}
	if r.Match(&adapter.InboundContext{Destination: M.ParseSocksaddr("fixture.test:443")}) {
		t.Fatal("unexpected match")
	}
}
