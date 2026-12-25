package main

import (
	"context"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing/service"
)

// The desktop owns node/mode preferences. Enabling sing-box's rule cache must
// not let a remembered Clash API selection override the newly generated config.
// The original cache still owns its lifecycle; rules are delegated to it.
type ruleCache struct{ adapter.CacheFile }

func (ruleCache) LoadSelected(string) string          { return "" }
func (ruleCache) StoreSelected(string, string) error  { return nil }
func (ruleCache) LoadMode() string                    { return "" }
func (ruleCache) StoreMode(string) error              { return nil }
func (ruleCache) LoadGroupExpand(string) (bool, bool) { return false, false }
func (ruleCache) StoreGroupExpand(string, bool) error { return nil }

func isolateRuleCache(ctx context.Context) {
	if cache := service.FromContext[adapter.CacheFile](ctx); cache != nil {
		service.MustRegister[adapter.CacheFile](ctx, ruleCache{cache})
	}
}
