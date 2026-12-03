package main

import (
	"fmt"

	C "github.com/sagernet/sing-box/constant"
	"github.com/sagernet/sing-box/option"
)

// 1.15 禁止旧规则下载配置。只迁移内存配置，保留订阅源文件及原有下载出口。
func migrateRuleSetHTTPClients(options *option.Options) error {
	if options.Route == nil {
		return nil
	}
	for i := range options.Route.RuleSet {
		rule := &options.Route.RuleSet[i]
		if rule.Type != C.RuleSetTypeRemote {
			continue
		}
		remote := &rule.RemoteOptions
		if remote.HTTPClient != nil && !remote.HTTPClient.IsEmpty() {
			if remote.DownloadDetour != "" {
				return fmt.Errorf("rule-set %v: http_client conflicts with download_detour", rule.Tag)
			}
			continue
		}
		if remote.DownloadDetour != "" {
			remote.HTTPClient = &option.HTTPClientOptions{
				DialerOptions:           option.DialerOptions{Detour: remote.DownloadDetour},
				DisableEmptyDirectCheck: true,
			}
			remote.DownloadDetour = ""
		} else if len(options.HTTPClients) == 0 && options.Route.DefaultHTTPClient == "" {
			// 与旧内核一致：默认路由出口下载，不能擅自改为直连。
			remote.HTTPClient = &option.HTTPClientOptions{
				DefaultOutbound:         true,
				DisableEmptyDirectCheck: true,
			}
		}
	}
	return nil
}
