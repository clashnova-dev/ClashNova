package main

import (
	"context"
	"fmt"
	"net"
	"os"
	"slices"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/adapter/outbound"
	"github.com/sagernet/sing-box/common/dialer"
	"github.com/sagernet/sing-box/common/tls"
	"github.com/sagernet/sing-box/log"
	"github.com/sagernet/sing-box/option"
	M "github.com/sagernet/sing/common/metadata"
	N "github.com/sagernet/sing/common/network"
	"github.com/sagernet/sing/common/uot"
	"github.com/sagernet/sing/protocol/socks"
)

type socksTLSOptions struct {
	option.SOCKSOutboundOptions
	option.OutboundTLSOptionsContainer
}
type socksTLSOutbound struct {
	outbound.Adapter
	client N.Dialer
	udp    bool
}

func registerSocksTLS(registry *outbound.Registry) {
	outbound.Register[socksTLSOptions](registry, "socks-tls", newSocksTLS)
}
func newSocksTLS(ctx context.Context, _ adapter.Router, logger log.ContextLogger, tag string, options socksTLSOptions) (adapter.Outbound, error) {
	if options.TLS == nil || !options.TLS.Enabled {
		return nil, fmt.Errorf("socks-tls requires TLS")
	}
	if options.Version != "" && options.Version != "5" {
		return nil, fmt.Errorf("socks-tls requires SOCKS5")
	}
	base, err := dialer.New(ctx, options.DialerOptions, options.ServerIsDomain())
	if err != nil {
		return nil, err
	}
	encrypted, err := tls.NewDialerFromOptions(base, tls.ClientOptions{
		Context:        ctx,
		Logger:         logger,
		ServerAddress:  options.Server,
		Options:        *options.TLS,
		DomainResolver: options.DomainResolver,
	})
	if err != nil {
		return nil, err
	}
	var client N.Dialer = socks.NewClient(encrypted, options.ServerOptions.Build(), socks.Version5, options.Username, options.Password)
	udp := options.UDPOverTCP != nil && options.UDPOverTCP.Enabled
	networks := []string{N.NetworkTCP}
	if udp {
		client = &uot.Client{Dialer: client, Version: options.UDPOverTCP.Version}
		networks = options.Network.Build()
	}
	// 普通 SOCKS UDP relay 不受 TLS 保护。仅允许通过已加密 TCP 传输的 UoT，绝不回退为明文。
	return &socksTLSOutbound{Adapter: outbound.NewAdapterWithDialerOptions("socks-tls", tag, networks, options.DialerOptions), client: client, udp: udp && slices.Contains(networks, N.NetworkUDP)}, nil
}
func (s *socksTLSOutbound) DialContext(ctx context.Context, network string, destination M.Socksaddr) (net.Conn, error) {
	if N.NetworkName(network) != N.NetworkTCP && !(s.udp && N.NetworkName(network) == N.NetworkUDP) {
		return nil, os.ErrInvalid
	}
	return s.client.DialContext(ctx, network, destination)
}
func (s *socksTLSOutbound) ListenPacket(ctx context.Context, destination M.Socksaddr) (net.PacketConn, error) {
	if !s.udp {
		return nil, os.ErrInvalid
	}
	return s.client.ListenPacket(ctx, destination)
}
