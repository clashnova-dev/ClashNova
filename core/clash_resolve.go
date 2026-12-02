package main

import (
	"context"
	"fmt"
	"net/netip"
	"reflect"
	"slices"

	"github.com/sagernet/sing-box/adapter"
	C "github.com/sagernet/sing-box/constant"
	"github.com/sagernet/sing-box/log"
	"github.com/sagernet/sing-box/option"
	"github.com/sagernet/sing/service"
)

const clashResolveInbound = "clashnova-clash-resolve"

type clashResolveRule struct {
	adapter.Rule
	ctx    context.Context
	lookup func(context.Context, string, adapter.DNSQueryOptions) ([]netip.Addr, error)
}

// Clash 的 IP 条件按顺序尝试解析，失败只表示该 IP 条件不命中，后面的域名规则仍可代理。
// 只替换转换器生成的保留标记；原生 resolve 动作及其错误语义不变。
func installClashResolve(ctx context.Context, router adapter.Router, route *option.RouteOptions) error {
	if route == nil {
		return nil
	}
	expected := option.DefaultRule{}
	expected.Inbound = []string{clashResolveInbound}
	expected.Action = C.RuleActionTypeResolve
	rules := router.Rules()
	for index, rule := range route.Rules {
		if rule.Type != C.RuleTypeDefault || !slices.Contains(rule.DefaultOptions.Inbound, clashResolveInbound) {
			continue
		}
		if !reflect.DeepEqual(rule.DefaultOptions, expected) {
			return fmt.Errorf("invalid Clash resolve marker")
		}
		dns := service.FromContext[adapter.DNSRouter](ctx)
		if dns == nil {
			return fmt.Errorf("Clash resolve requires DNS router")
		}
		rules[index] = &clashResolveRule{Rule: rules[index], ctx: ctx, lookup: dns.Lookup}
	}
	return nil
}

func (r *clashResolveRule) Match(metadata *adapter.InboundContext) bool {
	if !metadata.Destination.IsDomain() || len(metadata.DestinationAddresses) > 0 {
		return false
	}
	// Match 接口没有请求上下文；使用内核生命周期上下文和有界超时，退出时会取消解析。
	ctx, cancel := context.WithTimeout(adapter.WithContext(r.ctx, metadata), C.DNSTimeout)
	defer cancel()
	addresses, err := r.lookup(ctx, metadata.Destination.Fqdn, adapter.DNSQueryOptions{Timeout: C.DNSTimeout})
	if err == nil {
		metadata.DestinationAddresses = addresses
	} else {
		log.StdLogger().DebugContext(ctx, "Clash resolve failed, continuing rules: ", err)
	}
	// 解析是非终止步骤，始终让路由器继续匹配，不能再执行原生的致命 resolve。
	return false
}

func (r *clashResolveRule) String() string { return "clash-resolve" }
