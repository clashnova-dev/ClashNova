package libbox

import (
	"context"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/miekg/dns"
	box "github.com/sagernet/sing-box"
)

// 直接使用 libbox 的 baseContext / CheckConfig，避免桌面包装器掩盖移动端差异。
func TestClashNovaMigratedProfiles(t *testing.T) {
	directory := os.Getenv("CLASHNOVA_MOBILE_FIXTURES")
	if directory == "" {
		t.Fatal("CLASHNOVA_MOBILE_FIXTURES is required")
	}
	files, err := filepath.Glob(filepath.Join(directory, "*.json"))
	if err != nil || len(files) < 5 {
		t.Fatalf("missing migrated fixtures: %v (%d)", err, len(files))
	}
	for _, path := range files {
		t.Run(filepath.Base(path), func(t *testing.T) {
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if err = CheckConfig(string(raw)); err != nil {
				t.Fatal(err)
			}
			formatted, err := FormatConfig(string(raw))
			if err != nil || !strings.Contains(formatted.Value, "outbounds") {
				t.Fatalf("format: %v", err)
			}
			ctx, cancel := context.WithCancel(baseContext(nil))
			defer cancel()
			options, err := parseConfig(ctx, string(raw))
			if err != nil {
				t.Fatal(err)
			}
			instance, err := box.New(box.Options{Context: ctx, Options: options})
			if err != nil {
				t.Fatal(err)
			}
			defer instance.Close()
			if err = instance.Start(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

// libbox 不使用桌面包装器的弃用兼容管理器，因此单独验证旧策略仍按预期返回 DNS 响应。
func TestClashNovaDNSResponses(t *testing.T) {
	upstream := func(address string) int {
		conn, err := net.ListenPacket("udp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		server := &dns.Server{PacketConn: conn, Handler: dns.HandlerFunc(func(w dns.ResponseWriter, q *dns.Msg) {
			reply := new(dns.Msg)
			reply.SetReply(q)
			if q.Question[0].Qtype == dns.TypeA && (q.Question[0].Name != "empty.test." || address == "203.0.113.9") {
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
		name, rule, want string
		qtype            uint16
	}{
		{"new_udp", `{"domain":"fixture.test","server":"upstream"}`, "10.1.2.3", dns.TypeA},
		{"legacy_strategy", `{"domain":"fixture.test","server":"upstream","strategy":"ipv6_only"}`, "", dns.TypeA},
		{"address_filter", `{"ip_cidr":"10.0.0.0/8","server":"upstream"}`, "10.1.2.3", dns.TypeA},
		{"address_miss", `{"ip_cidr":"192.168.0.0/16","server":"upstream"}`, "203.0.113.9", dns.TypeA},
		{"empty_accepted", `{"rule_set":"private","rule_set_ip_cidr_accept_empty":true,"server":"upstream"}`, "", dns.TypeA},
		{"empty_rejected", `{"rule_set":"private","server":"upstream"}`, "203.0.113.9", dns.TypeA},
	} {
		t.Run(tc.name, func(t *testing.T) {
			port, err := net.ListenPacket("udp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			listenPort := port.LocalAddr().(*net.UDPAddr).Port
			port.Close()
			raw := fmt.Sprintf(`{"log":{"disabled":true},"inbounds":[{"type":"direct","tag":"dns-in","listen":"127.0.0.1","listen_port":%d,"network":"udp"}],"outbounds":[{"type":"direct","tag":"direct"}],"dns":{"servers":[{"type":"udp","tag":"upstream","server":"127.0.0.1","server_port":%d},{"type":"udp","tag":"fallback","server":"127.0.0.1","server_port":%d}],"rules":[%s],"final":"fallback"},"route":{"rules":[{"inbound":"dns-in","action":"hijack-dns"}],"rule_set":[{"type":"inline","tag":"private","rules":[{"ip_cidr":"10.0.0.0/8"}]}]}}`, listenPort, first, second, tc.rule)
			ctx, cancel := context.WithCancel(baseContext(nil))
			defer cancel()
			options, err := parseConfig(ctx, raw)
			if err != nil {
				t.Fatal(err)
			}
			instance, err := box.New(box.Options{Context: ctx, Options: options})
			if err != nil {
				t.Fatal(err)
			}
			defer instance.Close()
			if err = instance.Start(); err != nil {
				t.Fatal(err)
			}
			q := new(dns.Msg)
			domain := "fixture.test."
			if strings.HasPrefix(tc.name, "empty_") {
				domain = "empty.test."
			}
			q.SetQuestion(domain, tc.qtype)
			reply, _, err := (&dns.Client{Timeout: 2 * time.Second}).Exchange(q, fmt.Sprintf("127.0.0.1:%d", listenPort))
			if err != nil {
				t.Fatal(err)
			}
			got := ""
			for _, answer := range reply.Answer {
				if a, ok := answer.(*dns.A); ok {
					got = a.A.String()
				}
			}
			if reply.Rcode != dns.RcodeSuccess || got != tc.want {
				t.Fatalf("response=%v, want A=%q", reply, tc.want)
			}
		})
	}
}
