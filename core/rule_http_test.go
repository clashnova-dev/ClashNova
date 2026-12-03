package main

import (
	"testing"

	C "github.com/sagernet/sing-box/constant"
	"github.com/sagernet/sing-box/option"
)

func TestRuleSetHTTPMigrationPreservesDownloadRouting(t *testing.T) {
	for _, detour := range []string{"", "proxy"} {
		options := option.Options{Route: &option.RouteOptions{RuleSet: []option.RuleSet{{
			Type:          C.RuleSetTypeRemote,
			RemoteOptions: option.RemoteRuleSet{DownloadDetour: detour},
		}}}}
		if err := migrateRuleSetHTTPClients(&options); err != nil {
			t.Fatal(err)
		}
		remote := options.Route.RuleSet[0].RemoteOptions
		if remote.DownloadDetour != "" || remote.HTTPClient == nil || remote.HTTPClient.IsEmpty() ||
			remote.HTTPClient.Detour != detour || remote.HTTPClient.DefaultOutbound != (detour == "") {
			t.Fatalf("download routing changed: %+v", remote)
		}
	}
}

func TestRuleSetHTTPMigrationPreservesExplicitClients(t *testing.T) {
	client := &option.HTTPClientOptions{Tag: "custom"}
	options := option.Options{HTTPClients: []option.HTTPClient{{Tag: "custom"}}, Route: &option.RouteOptions{
		RuleSet: []option.RuleSet{
			{Type: C.RuleSetTypeRemote, RemoteOptions: option.RemoteRuleSet{HTTPClient: client}},
			{Type: C.RuleSetTypeRemote},
		},
	}}
	if err := migrateRuleSetHTTPClients(&options); err != nil {
		t.Fatal(err)
	}
	if options.Route.RuleSet[0].RemoteOptions.HTTPClient != client || options.Route.RuleSet[1].RemoteOptions.HTTPClient != nil {
		t.Fatal("explicit/default HTTP client was replaced")
	}
	options.Route.RuleSet[0].RemoteOptions.DownloadDetour = "other"
	if migrateRuleSetHTTPClients(&options) == nil {
		t.Fatal("conflicting download options were silently accepted")
	}
}
