package main

import (
	"fmt"
	"net"
	"testing"
	"time"

	"github.com/miekg/dns"
	"github.com/sagernet/sing-box/experimental/deprecated"
)

type noteRecorder struct{ notes []deprecated.Note }

func (r *noteRecorder) ReportDeprecated(n deprecated.Note) { r.notes = append(r.notes, n) }

func TestDNSCompatibilityDoesNotEnableOtherDeprecatedFeatures(t *testing.T) {
	recorder := &noteRecorder{}
	manager := subscriptionDeprecations{fallback: recorder}
	for _, n := range []deprecated.Note{deprecated.OptionLegacyDNSRuleStrategy, deprecated.OptionLegacyDNSAddressFilter, deprecated.OptionRuleSetIPCIDRAcceptEmpty} {
		manager.ReportDeprecated(n)
	}
	if len(recorder.notes) != 0 {
		t.Fatal("supported 1.15 rules rejected")
	}
	manager.ReportDeprecated(deprecated.OptionInlineACME)
	if len(recorder.notes) != 1 {
		t.Fatal("unrelated deprecated feature was enabled")
	}
}

// 使用两个本地 DNS 上游验证返回值，不能只证明配置能解析。
func TestLegacyDNSRulesKeepResponsesOn115(t *testing.T) {
	upstream := func(address string) int {
		conn, err := net.ListenPacket("udp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		server := &dns.Server{PacketConn: conn, Handler: dns.HandlerFunc(func(w dns.ResponseWriter, q *dns.Msg) {
			reply := new(dns.Msg)
			reply.SetReply(q)
			if (q.Question[0].Name != "empty.test." || address == "203.0.113.9") && q.Question[0].Qtype == dns.TypeA {
				rr, _ := dns.NewRR(q.Question[0].Name + " 60 IN A " + address)
				reply.Answer = []dns.RR{rr}
			}
			_ = w.WriteMsg(reply)
		})}
		go server.ActivateAndServe()
		t.Cleanup(func() { _ = server.Shutdown() })
		return conn.LocalAddr().(*net.UDPAddr).Port
	}
	first, second := upstream("10.1.2.3"), upstream("203.0.113.9")
	for _, tc := range []struct {
		name, rule, domain, want string
		qtype                    uint16
	}{
		{"cache", `{"domain":"yes.test","server":"one"}`, "yes.test", "10.1.2.3", dns.TypeA},
		{"ipv4", `{"domain":"yes.test","server":"one","strategy":"ipv4_only"}`, "yes.test", "", dns.TypeAAAA},
		{"prefer", `{"domain":"yes.test","server":"one","strategy":"prefer_ipv6"}`, "yes.test", "10.1.2.3", dns.TypeA},
		{"address hit", `{"ip_cidr":"10.0.0.0/8","server":"one"}`, "yes.test", "10.1.2.3", dns.TypeA},
		{"address miss", `{"ip_cidr":"192.168.0.0/16","server":"one"}`, "yes.test", "203.0.113.9", dns.TypeA},
		{"empty accepted", `{"rule_set":"private","rule_set_ip_cidr_accept_empty":true,"server":"one"}`, "empty.test", "", dns.TypeA},
		{"empty rejected", `{"rule_set":"private","server":"one"}`, "empty.test", "203.0.113.9", dns.TypeA},
		{"ipv6", `{"domain":"yes.test","server":"one","strategy":"ipv6_only"}`, "yes.test", "", dns.TypeA},
		{"nested", `{"type":"logical","mode":"and","rules":[{"domain":"yes.test"},{"ip_is_private":true}],"server":"one"}`, "yes.test", "10.1.2.3", dns.TypeA},
	} {
		t.Run(tc.name, func(t *testing.T) {
			port := freePolicyPort(t)
			cfg := fmt.Sprintf(`{"log":{"disabled":true},"inbounds":[{"type":"direct","tag":"dns-in","listen":"127.0.0.1","listen_port":%d,"network":"udp"}],"outbounds":[{"type":"direct","tag":"direct"}],"dns":{"independent_cache":true,"servers":[{"type":"udp","tag":"one","server":"127.0.0.1","server_port":%d},{"type":"udp","tag":"two","server":"127.0.0.1","server_port":%d}],"rules":[%s],"final":"two"},"route":{"default_domain_resolver":"one","rules":[{"inbound":"dns-in","action":"hijack-dns"}],"rule_set":[{"type":"inline","tag":"private","rules":[{"ip_cidr":"10.0.0.0/8"}]}]}}`, port, first, second, tc.rule)
			instance, cancel, err := create(writeConfig(t, cfg))
			if err != nil {
				t.Fatal(err)
			}
			defer cancel()
			defer instance.Close()
			if err = instance.Start(); err != nil {
				t.Fatal(err)
			}
			q := new(dns.Msg)
			q.SetQuestion(dns.Fqdn(tc.domain), tc.qtype)
			answer, _, err := (&dns.Client{Timeout: 2 * time.Second}).Exchange(q, fmt.Sprintf("127.0.0.1:%d", port))
			if err != nil {
				t.Fatal(err)
			}
			got := ""
			for _, rr := range answer.Answer {
				if a, ok := rr.(*dns.A); ok {
					got = a.A.String()
				}
			}
			if got != tc.want {
				t.Fatalf("got %q want %q", got, tc.want)
			}
		})
	}
}
