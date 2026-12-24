package main

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	box "github.com/sagernet/sing-box"
	"github.com/sagernet/sing-box/adapter"
	M "github.com/sagernet/sing/common/metadata"
)

// 全部对端都在回环上，不读取用户节点，也不修改系统代理、路由或 DNS。
func matrixBox(t *testing.T, config map[string]any) *box.Box {
	t.Helper()
	if config["log"] == nil {
		config["log"] = map[string]any{"disabled": true}
	}
	raw, err := json.Marshal(config)
	if err != nil {
		t.Fatal(err)
	}
	instance, cancel, err := create(writeConfig(t, string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { instance.Close(); cancel() })
	if err = instance.Start(); err != nil {
		t.Fatal(err)
	}
	return instance
}

func matrixPort(t *testing.T, udp bool) int {
	t.Helper()
	if udp {
		listener, err := net.ListenPacket("udp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		return listener.LocalAddr().(*net.UDPAddr).Port
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	return listener.Addr().(*net.TCPAddr).Port
}

func matrixEcho(t *testing.T, outbound adapter.Outbound, network string, target ...string) {
	t.Helper()
	var destination string
	if network == "tcp" {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		destination = listener.Addr().String()
		go func() {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
			conn.SetDeadline(time.Now().Add(5 * time.Second))
			io.Copy(conn, conn)
		}()
	} else {
		listener, err := net.ListenPacket("udp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		destination = listener.LocalAddr().String()
		go func() {
			buf := make([]byte, 4096)
			n, addr, err := listener.ReadFrom(buf)
			if err == nil {
				listener.WriteTo(buf[:n], addr)
			}
		}()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if len(target) != 0 {
		_, port, _ := net.SplitHostPort(destination)
		destination = net.JoinHostPort(target[0], port)
	}
	conn, err := outbound.DialContext(ctx, network, M.ParseSocksaddr(destination))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(5 * time.Second))
	want := "clashnova-1.15-protocol-echo"
	if _, err = conn.Write([]byte(want)); err != nil {
		t.Fatal(err)
	}
	// UDP 以完整报文读取，预留嵌套代理头空间；不能把截断报文当 TCP 流继续拼接。
	buf := make([]byte, 4096)
	var n int
	if network == "udp" {
		n, err = conn.Read(buf)
	} else {
		n, err = io.ReadFull(conn, buf[:len(want)])
	}
	if err != nil || string(buf[:n]) != want {
		t.Fatalf("%s tunnel echo: %q, %v", network, buf[:n], err)
	}
}

func TestProtocolMatrixTLSAndReality(t *testing.T) {
	decoy := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	decoy.TLS = &tls.Config{MinVersion: tls.VersionTLS13}
	decoy.StartTLS()
	defer decoy.Close()
	cert := decoy.TLS.Certificates[0]
	key, err := x509.MarshalPKCS8PrivateKey(cert.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	certificate := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]}))
	privateKey := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: key}))
	reality, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	for _, protocol := range []string{"trojan", "hysteria2", "vmess", "vmess-tls", "vmess-ws", "reality", "reality-firefox"} {
		t.Run(protocol, func(t *testing.T) {
			port := matrixPort(t, protocol == "hysteria2")
			serverTLS := map[string]any{"enabled": true, "certificate": []string{certificate}, "key": []string{privateKey}}
			clientTLS := map[string]any{"enabled": true, "server_name": "example.com", "certificate": []string{certificate}}
			inbound := map[string]any{"type": protocol, "listen": "127.0.0.1", "listen_port": port, "tls": serverTLS, "users": []any{map[string]any{"name": "fixture", "password": "fixture-password"}}}
			outbound := map[string]any{"type": protocol, "tag": "proxy", "server": "127.0.0.1", "server_port": port, "password": "fixture-password", "tls": clientTLS}
			if protocol == "hysteria2" {
				inbound["obfs"] = map[string]any{"type": "salamander", "password": "fixture-obfs"}
				outbound["obfs"] = inbound["obfs"]
			}
			// 覆盖 Clash 订阅常见的无 TLS、TLS 和 WebSocket 三种 VMess 接入方式。
			const uuid = "00000000-0000-4000-8000-000000000001"
			switch protocol {
			case "vmess", "vmess-tls", "vmess-ws":
				inbound["type"] = "vmess"
				inbound["users"] = []any{map[string]any{"uuid": uuid}}
				outbound["type"], outbound["uuid"], outbound["security"] = "vmess", uuid, "auto"
				delete(outbound, "password")
				if protocol == "vmess" {
					delete(inbound, "tls")
					delete(outbound, "tls")
				} else if protocol == "vmess-ws" {
					ws := map[string]any{"type": "ws", "path": "/", "headers": map[string]string{"Host": "example.com"}}
					inbound["transport"], outbound["transport"] = ws, ws
				}
			case "reality", "reality-firefox":
				fingerprint := "chrome"
				if protocol == "reality-firefox" {
					fingerprint = "firefox"
				}
				inbound["type"] = "vless"
				inbound["users"] = []any{map[string]any{"uuid": uuid, "flow": "xtls-rprx-vision"}}
				inbound["tls"] = map[string]any{"enabled": true, "server_name": "example.com", "reality": map[string]any{"enabled": true, "private_key": base64.RawURLEncoding.EncodeToString(reality.Bytes()), "short_id": []string{"1234"}, "handshake": map[string]any{"server": "127.0.0.1", "server_port": decoy.Listener.Addr().(*net.TCPAddr).Port}}}
				outbound["type"], outbound["uuid"], outbound["flow"] = "vless", uuid, "xtls-rprx-vision"
				delete(outbound, "password")
				outbound["tls"] = map[string]any{"enabled": true, "server_name": "example.com", "utls": map[string]any{"enabled": true, "fingerprint": fingerprint}, "reality": map[string]any{"enabled": true, "public_key": base64.RawURLEncoding.EncodeToString(reality.PublicKey().Bytes()), "short_id": "1234"}}
			}
			matrixBox(t, map[string]any{"inbounds": []any{inbound}, "outbounds": []any{map[string]any{"type": "direct", "tag": "direct"}}})
			if outbound["type"] == "vmess" || outbound["type"] == "vless" {
				outbound["packet_encoding"] = "xudp"
			}
			client := matrixBox(t, map[string]any{"outbounds": []any{outbound}})
			proxy, ok := client.Outbound().Outbound("proxy")
			if !ok {
				t.Fatal("missing proxy")
			}
			for _, network := range []string{"tcp", "udp"} {
				t.Run(network, func(t *testing.T) { matrixEcho(t, proxy, network) })
			}
		})
	}
}

func TestProtocolMatrixWireGuardEndpoint(t *testing.T) {
	clientKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	serverKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	port := matrixPort(t, true)
	key := func(bytes []byte) string { return base64.StdEncoding.EncodeToString(bytes) }
	server := map[string]any{"type": "wireguard", "tag": "wg", "system": false, "address": []string{"10.77.0.2/32"}, "private_key": key(serverKey.Bytes()), "listen_port": port,
		"peers": []any{map[string]any{"public_key": key(clientKey.PublicKey().Bytes()), "allowed_ips": []string{"10.77.0.1/32"}}}}
	matrixBox(t, map[string]any{"endpoints": []any{server}, "outbounds": []any{map[string]any{"type": "direct", "tag": "direct"}}, "route": map[string]any{"final": "direct", "rules": []any{map[string]any{"action": "route-options", "override_address": "127.0.0.1"}}}})
	client := map[string]any{"type": "wireguard", "tag": "wg", "system": false, "address": []string{"10.77.0.1/32"}, "private_key": key(clientKey.Bytes()),
		"peers": []any{map[string]any{"address": "127.0.0.1", "port": port, "public_key": key(serverKey.PublicKey().Bytes()), "allowed_ips": []string{"0.0.0.0/0"}}}}
	instance := matrixBox(t, map[string]any{"endpoints": []any{client}})
	proxy, ok := instance.Outbound().Outbound("wg")
	if !ok {
		t.Fatal("missing WireGuard endpoint")
	}
	for _, network := range []string{"tcp", "udp"} {
		t.Run(network, func(t *testing.T) { matrixEcho(t, proxy, network, "10.77.0.2") })
	}
}

// 两跳必须经过入口；入口停止后不允许绕过 detour 直连出口，恢复后可重新建立链路。
func TestProtocolMatrixChainReconnect(t *testing.T) {
	entryPort, exitPort := matrixPort(t, false), matrixPort(t, false)
	entryConfig := map[string]any{"inbounds": []any{map[string]any{"type": "mixed", "listen": "127.0.0.1", "listen_port": entryPort}}, "outbounds": []any{map[string]any{"type": "direct"}}}
	entry := matrixBox(t, entryConfig)
	matrixBox(t, map[string]any{"inbounds": []any{map[string]any{"type": "mixed", "listen": "127.0.0.1", "listen_port": exitPort}}, "outbounds": []any{map[string]any{"type": "direct"}}})
	client := matrixBox(t, map[string]any{"outbounds": []any{
		map[string]any{"type": "socks", "tag": "entry", "server": "127.0.0.1", "server_port": entryPort, "version": "5"},
		map[string]any{"type": "socks", "tag": "exit", "server": "127.0.0.1", "server_port": exitPort, "version": "5", "detour": "entry"},
	}})
	proxy, ok := client.Outbound().Outbound("exit")
	if !ok {
		t.Fatal("missing exit")
	}
	matrixEcho(t, proxy, "tcp")
	matrixEcho(t, proxy, "udp")
	// 目标和出口仍然在线，失败只能来自入口中断，不能用关闭的目标端口制造假阳性。
	target, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	if err := entry.Close(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	conn, err := proxy.DialContext(ctx, "tcp", M.ParseSocksaddr(target.Addr().String()))
	if err == nil {
		conn.Close()
		t.Fatal("chain bypassed its stopped entry")
	}
	matrixBox(t, entryConfig)
	matrixEcho(t, proxy, "tcp")
	matrixEcho(t, proxy, "udp")
}
