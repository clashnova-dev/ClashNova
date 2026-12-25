package main

import (
	"strings"

	C "github.com/sagernet/sing-box/constant"
	"github.com/sagernet/sing-box/experimental/deprecated"
	"github.com/sagernet/sing-box/option"
)

// 1.15 仍实现完整的旧 DNS 匹配语义，但 CLI 的弃用管理器会提前退出。
// 只接纳已用真实 DNS 响应验证的三种旧规则；不全局启用废弃功能，也不删除
// strategy/地址条件而改变分流。1.16 移除实现后必须重新评估，不能自动沿用。
type subscriptionDeprecations struct{ fallback deprecated.Manager }

func (m subscriptionDeprecations) ReportDeprecated(note deprecated.Note) {
	if strings.HasPrefix(C.Version, "1.15.") {
		switch note.Name {
		case deprecated.OptionLegacyDNSRuleStrategy.Name,
			deprecated.OptionLegacyDNSAddressFilter.Name,
			deprecated.OptionRuleSetIPCIDRAcceptEmpty.Name:
			return
		}
	}
	m.fallback.ReportDeprecated(note)
}

func migrateDNSCache(options *option.Options) {
	if options.DNS != nil {
		// 上游已经按服务器隔离缓存，旧 independent_cache 不再有作用。
		options.DNS.IndependentCache = false
	}
}
