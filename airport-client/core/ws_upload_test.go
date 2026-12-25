package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/pem"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	M "github.com/sagernet/sing/common/metadata"
)

// 分别检查服务端收到的请求体和客户端收到的回执，不能把 WS 握手成功当作上传成功。
func TestVLESSWebsocketUpload(t *testing.T) {
	const uuid = "00000000-0000-4000-8000-000000000001"
	data := make([]byte, 1<<20)
	if _, err := rand.Read(data); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(data)
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := sha256.New()
		if n, err := io.Copy(h, r.Body); err != nil || n != int64(len(data)) {
			http.Error(w, "incomplete", 400)
			return
		}
		w.Write(h.Sum(nil))
	}))
	defer origin.Close()
	fixture := httptest.NewTLSServer(http.NotFoundHandler())
	defer fixture.Close()
	cert := fixture.TLS.Certificates[0]
	key, err := x509.MarshalPKCS8PrivateKey(cert.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	ca := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]}))
	privateKey := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: key}))
	for _, mode := range []string{"native", "chrome", "fragment", "record_fragment", "early-data", "tls12"} {
		t.Run(mode, func(t *testing.T) {
			port := matrixPort(t, false)
			ws := map[string]any{"type": "ws", "path": "/ws"}
			tls := map[string]any{"enabled": true, "server_name": "example.com", "certificate": []string{ca}}
			switch mode {
			case "chrome":
				tls["utls"] = map[string]any{"enabled": true, "fingerprint": "chrome"}
			case "fragment", "record_fragment":
				tls[mode] = true
			case "early-data":
				ws["max_early_data"] = 2048
				ws["early_data_header_name"] = "Sec-WebSocket-Protocol"
			case "tls12":
				tls["min_version"] = "1.2"
				tls["max_version"] = "1.2"
				tls["cipher_suites"] = []string{"TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256"}
			}
			inbound := map[string]any{"type": "vless", "listen": "127.0.0.1", "listen_port": port, "users": []any{map[string]any{"uuid": uuid}}, "transport": ws,
				"tls": map[string]any{"enabled": true, "certificate": []string{ca}, "key": []string{privateKey}}}
			matrixBox(t, map[string]any{"inbounds": []any{inbound}, "outbounds": []any{map[string]any{"type": "direct"}}})
			outbound := map[string]any{"tag": "proxy", "type": "vless", "server": "127.0.0.1", "server_port": port, "uuid": uuid, "transport": ws, "tls": tls}
			client := matrixBox(t, map[string]any{"outbounds": []any{outbound}})
			proxy, ok := client.Outbound().Outbound("proxy")
			if !ok {
				t.Fatal("missing proxy")
			}
			transport := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
				return proxy.DialContext(ctx, network, M.ParseSocksaddr(address))
			}}
			httpClient := &http.Client{Transport: transport, Timeout: 10 * time.Second}
			resp, err := httpClient.Post(origin.URL, "application/octet-stream", bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			got, err := io.ReadAll(resp.Body)
			if err != nil || resp.StatusCode != 200 || !bytes.Equal(got, digest[:]) {
				t.Fatalf("upload status %d, hash %x, error %v", resp.StatusCode, got, err)
			}
		})
	}
}
