package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	M "github.com/sagernet/sing/common/metadata"
	"github.com/sagernet/sing/common/varbin"
	"github.com/sagernet/sing/protocol/socks/socks5"
)

func TestSocksTLSHandshakeAuthenticationAndCertificateValidation(t *testing.T) {
	certificateServer := httptest.NewTLSServer(nil)
	cert := certificateServer.TLS.Certificates[0]
	certificateServer.Close()
	trusted := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]}))
	for _, mode := range []string{"trusted", "untrusted", "wrong-name"} {
		t.Run(mode, func(t *testing.T) {
			listener, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			result := make(chan error, 1)
			go func() { result <- serveSocksTLSFixture(listener) }()
			tlsOptions := map[string]any{"enabled": true, "server_name": "127.0.0.1"}
			if mode != "untrusted" {
				tlsOptions["certificate"] = []string{trusted}
			}
			if mode == "wrong-name" {
				tlsOptions["server_name"] = "wrong.invalid"
			}
			raw, _ := json.Marshal(map[string]any{"outbounds": []any{map[string]any{"type": "socks-tls", "tag": "proxy", "server": "127.0.0.1", "server_port": listener.Addr().(*net.TCPAddr).Port, "username": "user", "password": "fixture", "tls": tlsOptions}}})
			instance, cancel, err := create(writeConfig(t, string(raw)))
			if err != nil {
				t.Fatal(err)
			}
			defer cancel()
			defer instance.Close()
			if err = instance.Start(); err != nil {
				t.Fatal(err)
			}
			proxy, _ := instance.Outbound().Outbound("proxy")
			ctx, stop := context.WithTimeout(context.Background(), 3*time.Second)
			defer stop()
			conn, err := proxy.DialContext(ctx, "tcp", M.ParseSocksaddr("example.test:443"))
			if mode == "trusted" {
				if err != nil {
					t.Fatal(err)
				}
				defer conn.Close()
				conn.SetDeadline(time.Now().Add(3 * time.Second))
				if _, err = conn.Write([]byte("ping")); err != nil {
					t.Fatal(err)
				}
				buffer := make([]byte, 4)
				if _, err = io.ReadFull(conn, buffer); err != nil || string(buffer) != "ping" {
					t.Fatalf("TLS echo: %q %v", buffer, err)
				}
				if _, err = proxy.ListenPacket(ctx, M.ParseSocksaddr("example.test:443")); err == nil {
					t.Fatal("unencrypted UDP must be rejected")
				}
			} else if err == nil {
				conn.Close()
				t.Fatal("untrusted TLS must fail without plaintext fallback")
			}
			select {
			case serverErr := <-result:
				if mode == "trusted" && serverErr != nil {
					t.Fatal(serverErr)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("fixture stalled")
			}
		})
	}
	if err := check(writeConfig(t, `{"outbounds":[{"type":"socks-tls","tag":"p","server":"127.0.0.1","server_port":443}]}`)); err == nil {
		t.Fatal("TLS must be mandatory")
	}
}
func serveSocksTLSFixture(listener net.Listener) error {
	conn, err := listener.Accept()
	if err != nil {
		return err
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(3 * time.Second))
	reader := varbin.StubReader(conn)
	auth, err := socks5.ReadAuthRequest(reader)
	if err != nil {
		return err
	}
	if len(auth.Methods) != 1 || auth.Methods[0] != socks5.AuthTypeUsernamePassword {
		return fmt.Errorf("missing authentication")
	}
	if err = socks5.WriteAuthResponse(conn, socks5.AuthResponse{Method: socks5.AuthTypeUsernamePassword}); err != nil {
		return err
	}
	credentials, err := socks5.ReadUsernamePasswordAuthRequest(reader)
	if err != nil {
		return err
	}
	if credentials.Username != "user" || credentials.Password != "fixture" {
		return fmt.Errorf("wrong credentials")
	}
	if err = socks5.WriteUsernamePasswordAuthResponse(conn, socks5.UsernamePasswordAuthResponse{Status: 0}); err != nil {
		return err
	}
	request, err := socks5.ReadRequest(reader)
	if err != nil {
		return err
	}
	if request.Command != socks5.CommandConnect || request.Destination.String() != "example.test:443" {
		return fmt.Errorf("wrong SOCKS destination: %v", request)
	}
	if err = socks5.WriteResponse(conn, socks5.Response{ReplyCode: 0, Bind: M.ParseSocksaddr("127.0.0.1:443")}); err != nil {
		return err
	}
	buffer := make([]byte, 4)
	if _, err = io.ReadFull(conn, buffer); err != nil {
		return err
	}
	_, err = conn.Write(buffer)
	return err
}

func TestSocksTLSExplicitTCPOnlyRejectsUDPBeforeDialing(t *testing.T) {
	instance, cancel, err := create(writeConfig(t, `{"outbounds":[{"type":"socks-tls","tag":"proxy","server":"127.0.0.1","server_port":1,"network":"tcp","udp_over_tcp":{"enabled":true},"tls":{"enabled":true}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	defer cancel()
	defer instance.Close()
	proxy, _ := instance.Outbound().Outbound("proxy")
	destination := M.ParseSocksaddr("example.test:443")
	if _, err := proxy.DialContext(context.Background(), "udp", destination); !errors.Is(err, os.ErrInvalid) {
		t.Fatalf("UDP must be rejected before any dial: %v", err)
	}
	if _, err := proxy.ListenPacket(context.Background(), destination); !errors.Is(err, os.ErrInvalid) {
		t.Fatalf("UDP must be rejected before any dial: %v", err)
	}
}
