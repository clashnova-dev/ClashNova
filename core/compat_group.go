package main

import (
	"context"
	"fmt"
	"hash/fnv"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/adapter/outbound"
	"github.com/sagernet/sing-box/log"
	"github.com/sagernet/sing/common/json/badoption"
	M "github.com/sagernet/sing/common/metadata"
	N "github.com/sagernet/sing/common/network"
	"github.com/sagernet/sing/service"
	"golang.org/x/net/publicsuffix"
)

type compatGroupOptions struct {
	Outbounds      []string           `json:"outbounds"`
	Strategy       string             `json:"strategy,omitempty"`
	HashKey        string             `json:"hash_key,omitempty"`
	URL            string             `json:"url,omitempty"`
	Interval       badoption.Duration `json:"interval,omitempty"`
	Timeout        badoption.Duration `json:"timeout,omitempty"`
	Lazy           bool               `json:"lazy,omitempty"`
	DisableUDP     bool               `json:"disable_udp,omitempty"`
	ExpectedStatus string             `json:"expected_status,omitempty"`
	Tolerance      uint16             `json:"tolerance,omitempty"`
}

type stickyEntry struct {
	tag     string
	expires time.Time
}
type compatGroup struct {
	outbound.Adapter
	ctx      context.Context
	manager  adapter.OutboundManager
	options  compatGroupOptions
	members  []adapter.Outbound
	mu       sync.Mutex
	failed   map[string]bool
	delays   map[string]time.Duration
	selected map[string]string
	sticky   map[string]stickyEntry
	next     uint64
	lastUse  time.Time
	cancel   context.CancelFunc
	done     chan struct{}
}

func registerCompatGroups(registry *outbound.Registry) {
	for _, kind := range []string{"clash-fallback", "clash-load-balance", "clash-url-test"} {
		outbound.Register[compatGroupOptions](registry, kind, func(ctx context.Context, _ adapter.Router, _ log.ContextLogger, tag string, options compatGroupOptions) (adapter.Outbound, error) {
			return newCompatGroup(ctx, kind, tag, options)
		})
	}
}

func newCompatGroup(ctx context.Context, kind, tag string, options compatGroupOptions) (*compatGroup, error) {
	if len(options.Outbounds) == 0 {
		return nil, fmt.Errorf("%s: empty group", tag)
	}
	for i, member := range options.Outbounds {
		if member == tag || slices.Contains(options.Outbounds[:i], member) {
			return nil, fmt.Errorf("%s: duplicate or self reference", tag)
		}
	}
	if options.Strategy == "" {
		options.Strategy = "consistent-hashing"
	}
	if !slices.Contains([]string{"round-robin", "consistent-hashing", "sticky-sessions"}, options.Strategy) {
		return nil, fmt.Errorf("%s: unsupported strategy", tag)
	}
	if options.HashKey != "" && (options.HashKey != "in-user" || options.Strategy == "round-robin") {
		return nil, fmt.Errorf("%s: unsupported hash key", tag)
	}
	if options.URL == "" {
		options.URL = "https://www.gstatic.com/generate_204"
	}
	parsed, err := url.Parse(options.URL)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, fmt.Errorf("%s: invalid health URL", tag)
	}
	if options.Interval == 0 {
		options.Interval = badoption.Duration(300 * time.Second)
	}
	if options.Timeout == 0 {
		options.Timeout = badoption.Duration(5 * time.Second)
	}
	if time.Duration(options.Interval) < time.Second || time.Duration(options.Timeout) < time.Millisecond || time.Duration(options.Timeout) > time.Minute {
		return nil, fmt.Errorf("%s: invalid health timing", tag)
	}
	if _, err := statusMatches(options.ExpectedStatus, 200); err != nil {
		return nil, err
	}
	networks := []string{N.NetworkTCP, N.NetworkUDP}
	if options.DisableUDP {
		networks = networks[:1]
	}
	return &compatGroup{Adapter: outbound.NewAdapter(kind, tag, networks, options.Outbounds), ctx: ctx, manager: service.FromContext[adapter.OutboundManager](ctx), options: options, failed: map[string]bool{}, delays: map[string]time.Duration{}, selected: map[string]string{}, sticky: map[string]stickyEntry{}}, nil
}

func (g *compatGroup) Start(stage adapter.StartStage, scope *adapter.Scope) error {
	if stage == adapter.StartStateStart {
		for _, tag := range g.options.Outbounds {
			member, ok := g.manager.Outbound(tag)
			if !ok {
				return fmt.Errorf("outbound not found: %s", tag)
			}
			g.members = append(g.members, member)
		}
	}
	if stage == adapter.StartStateStarted {
		ctx, cancel := context.WithCancel(g.ctx)
		g.cancel = cancel
		g.done = make(chan struct{})
		go func() {
			defer close(g.done)
			g.checkHealth(ctx)
			ticker := time.NewTicker(time.Duration(g.options.Interval))
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					g.mu.Lock()
					idle := g.options.Lazy && time.Since(g.lastUse) > time.Duration(g.options.Interval)
					g.mu.Unlock()
					if !idle {
						g.checkHealth(ctx)
					}
				}
			}
		}()
		scope.Add(g.Close)
	}
	return nil
}
func (g *compatGroup) Close() error {
	if g.cancel != nil {
		g.cancel()
		<-g.done
	}
	return nil
}
func (g *compatGroup) References() []string { return g.options.Outbounds }

// 不实现 OutboundGroup.Selected：sing-box 会提前展开该接口，导致按目标地址分流被绕过。
// 在实际 Dial/ListenPacket 时选择，TCP 连接和 UDP 会话一旦建立就不再切换节点。
func (g *compatGroup) candidates(ctx context.Context, network string, destination M.Socksaddr) []adapter.Outbound {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.lastUse = time.Now()
	var healthy, all []adapter.Outbound
	for _, member := range g.members {
		if slices.Contains(member.Network(), network) {
			all = append(all, member)
			if !g.failed[member.Tag()] {
				healthy = append(healthy, member)
			}
		}
	}
	if len(healthy) == 0 {
		healthy = all
	}
	if len(healthy) == 0 || g.Type() == "clash-fallback" {
		return healthy
	}
	index := 0
	if g.Type() == "clash-url-test" {
		// 按实测延迟选择；0 容差不替换为默认值，相同延迟保持原节点。
		best, current := -1, -1
		for i, member := range healthy {
			if member.Tag() == g.selected[network] {
				current = i
			}
			if delay, ok := g.delays[member.Tag()]; ok && (best < 0 || delay < g.delays[healthy[best].Tag()]) {
				best = i
			}
		}
		if best >= 0 {
			index = best
			if current >= 0 {
				if delay, ok := g.delays[healthy[current].Tag()]; ok && delay <= g.delays[healthy[best].Tag()]+time.Duration(g.options.Tolerance)*time.Millisecond {
					index = current
				}
			}
		} else if current >= 0 {
			index = current
		}
		g.selected[network] = healthy[index].Tag()
		return append(append([]adapter.Outbound{healthy[index]}, healthy[:index]...), healthy[index+1:]...)
	}
	key := destination.AddrString()
	if destination.IsFqdn() {
		if domain, err := publicsuffix.EffectiveTLDPlusOne(strings.ToLower(destination.Fqdn)); err == nil {
			key = domain
		}
	}
	if meta := adapter.ContextFrom(ctx); meta != nil {
		if g.options.HashKey == "in-user" && meta.User != "" {
			key = meta.User
		} else if g.options.Strategy == "sticky-sessions" {
			key = meta.Source.AddrString() + "|" + key
		}
	}
	switch g.options.Strategy {
	case "round-robin":
		index = int(g.next % uint64(len(healthy)))
		g.next++
	default:
		// Rendezvous hashing：节点失效时只重新分配落在该节点的目标。
		var score uint64
		for i, member := range healthy {
			h := fnv.New64a()
			h.Write([]byte(key + "\x00" + member.Tag()))
			if value := h.Sum64(); i == 0 || value > score {
				score = value
				index = i
			}
		}
		if g.options.Strategy == "sticky-sessions" {
			if entry, ok := g.sticky[key]; ok && time.Now().Before(entry.expires) {
				for i, member := range healthy {
					if member.Tag() == entry.tag {
						index = i
					}
				}
			}
			if _, ok := g.sticky[key]; !ok && len(g.sticky) >= 4096 {
				for k, v := range g.sticky {
					if time.Now().After(v.expires) {
						delete(g.sticky, k)
					}
				}
				if len(g.sticky) >= 4096 {
					for k := range g.sticky {
						delete(g.sticky, k)
						break
					}
				}
			}
			entry, ok := g.sticky[key]
			if !ok || time.Now().After(entry.expires) || entry.tag != healthy[index].Tag() {
				g.sticky[key] = stickyEntry{healthy[index].Tag(), time.Now().Add(10 * time.Minute)}
			}
		}
	}
	return append(healthy[index:], healthy[:index]...)
}
func (g *compatGroup) mark(tag string, failed bool) {
	g.mu.Lock()
	g.failed[tag] = failed
	g.mu.Unlock()
}
func (g *compatGroup) DialContext(ctx context.Context, network string, destination M.Socksaddr) (net.Conn, error) {
	var last error = fmt.Errorf("%s: no available %s outbound", g.Tag(), network)
	for _, member := range g.candidates(ctx, network, destination) {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		attempt, cancel := context.WithTimeout(ctx, time.Duration(g.options.Timeout))
		conn, err := member.DialContext(attempt, network, destination)
		cancel()
		if err == nil {
			return conn, nil
		}
		last = err
		if ctx.Err() == nil {
			g.mark(member.Tag(), true)
		}
	}
	return nil, last
}
func (g *compatGroup) ListenPacket(ctx context.Context, destination M.Socksaddr) (net.PacketConn, error) {
	if g.options.DisableUDP {
		return nil, fmt.Errorf("%s: UDP disabled", g.Tag())
	}
	var last error = fmt.Errorf("%s: no available UDP outbound", g.Tag())
	for _, member := range g.candidates(ctx, N.NetworkUDP, destination) {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		conn, err := member.ListenPacket(ctx, destination)
		if err == nil {
			return conn, nil
		}
		last = err
	}
	return nil, last
}
func statusMatches(pattern string, status int) (bool, error) {
	if pattern == "" || pattern == "*" {
		return true, nil
	}
	matched := false
	for _, part := range strings.Split(pattern, "/") {
		bounds := strings.Split(part, "-")
		if len(bounds) > 2 {
			return false, fmt.Errorf("invalid expected status")
		}
		lo, err := strconv.Atoi(bounds[0])
		if err != nil || lo < 100 || lo > 599 {
			return false, fmt.Errorf("invalid expected status")
		}
		hi := lo
		if len(bounds) == 2 {
			hi, err = strconv.Atoi(bounds[1])
			if err != nil || hi < lo || hi > 599 {
				return false, fmt.Errorf("invalid expected status")
			}
		}
		matched = matched || (status >= lo && status <= hi)
	}
	return matched, nil
}
func (g *compatGroup) checkHealth(ctx context.Context) {
	var wg sync.WaitGroup
	slots := make(chan struct{}, 4)
	for _, member := range g.members {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			wg.Wait()
			return
		}
		wg.Add(1)
		go func(member adapter.Outbound) {
			defer wg.Done()
			defer func() { <-slots }()
			probe, cancel := context.WithTimeout(ctx, time.Duration(g.options.Timeout))
			defer cancel()
			transport := &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				return member.DialContext(ctx, network, M.ParseSocksaddr(address))
			}, DisableKeepAlives: true}
			defer transport.CloseIdleConnections()
			client := http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
			req, err := http.NewRequestWithContext(probe, http.MethodHead, g.options.URL, nil)
			if err != nil {
				return
			}
			started := time.Now()
			res, err := client.Do(req)
			ok := false
			if err == nil {
				ok, _ = statusMatches(g.options.ExpectedStatus, res.StatusCode)
				res.Body.Close()
			}
			if ctx.Err() == nil {
				g.mu.Lock()
				g.failed[member.Tag()] = !ok
				if ok {
					g.delays[member.Tag()] = time.Since(started)
				} else {
					delete(g.delays, member.Tag())
				}
				g.mu.Unlock()
			}
		}(member)
	}
	wg.Wait()
}
