package libbox

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sagernet/sing-box/daemon"
	M "github.com/sagernet/sing/common/metadata"
	"github.com/sagernet/sing/service/filemanager"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/test/bufconn"
)

func TestClashNovaNodeDelay(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "HEAD" {
			t.Errorf("unexpected method %s", r.Method)
		}
		switch r.URL.Path {
		case "/slow":
			<-r.Context().Done()
		case "/blocked":
			http.Redirect(w, r, "/ok", http.StatusFound)
		case "/ok":
			w.WriteHeader(204)
		default:
			w.WriteHeader(403)
		}
	}))
	defer server.Close()
	dial := func(ctx context.Context, network string, dest M.Socksaddr) (net.Conn, error) {
		if dest.Fqdn != "through-node.invalid" {
			t.Errorf("unexpected destination %v", dest)
		}
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	for _, tc := range []struct {
		name  string
		paths []string
		want  int32
	}{
		{"third address succeeds", []string{"/slow", "/blocked", "/ok"}, 1},
		{"HTTP errors are not timeouts", []string{"/slow", "/blocked", "/denied"}, -2},
		{"all timed out", []string{"/slow", "/slow"}, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var urls []string
			for _, path := range tc.paths {
				urls = append(urls, "http://through-node.invalid"+path)
			}
			got := measureNode(context.Background(), dial, urls, 200*time.Millisecond)
			if got != tc.want && !(got > 0 && tc.want == 1) {
				t.Fatalf("delay %d, want %d", got, tc.want)
			}
		})
	}
}

func TestClashNovaProbeCancelsStalledDial(t *testing.T) {
	closed := make(chan struct{})
	dial := func(ctx context.Context, network string, dest M.Socksaddr) (net.Conn, error) {
		<-ctx.Done()
		close(closed)
		return nil, ctx.Err()
	}
	result := measureNode(context.Background(), dial, []string{"https://example.invalid"}, 100*time.Millisecond)
	if result != -1 {
		t.Fatalf("expected timeout, got %d", result)
	}
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("dial outlived probe")
	}
}

// 真正通过本地 RPC 进入内核，验证命令和参数绑定。拒绝出站不访问互联网。
func TestClashNovaNodeProbeRPC(t *testing.T) {
	ctx, cancel := context.WithCancel(filemanager.WithDefault(baseContext(nil), t.TempDir(), t.TempDir(), os.Getuid(), os.Getgid()))
	defer cancel()
	service := daemon.NewStartedService(daemon.ServiceOptions{Context: ctx, LogMaxLines: 16})
	defer service.Close()
	var attempts atomic.Int32
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			t.Errorf("unexpected proxy request: %s", r.Method)
		}
		attempts.Add(1)
		w.WriteHeader(http.StatusForbidden)
	}))
	defer proxy.Close()
	config := fmt.Sprintf(`{"log":{"disabled":true},"outbounds":[{"type":"http","tag":"node","server":"127.0.0.1","server_port":%d}]}`, proxy.Listener.Addr().(*net.TCPAddr).Port)
	if err := service.StartOrReloadService(ctx, config, &daemon.OverrideOptions{}); err != nil {
		t.Fatal(err)
	}
	defer service.CloseService()
	listener := bufconn.Listen(1024 * 1024)
	server := grpc.NewServer(grpc.ChainUnaryInterceptor(unaryAuthInterceptor, daemon.UnaryLocaleInterceptor))
	registerNodeProbe(server, service)
	go server.Serve(listener)
	defer server.Stop()
	conn, err := grpc.NewClient("passthrough:///probe", grpc.WithContextDialer(func(context.Context, string) (net.Conn, error) { return listener.Dial() }), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	client := &CommandClient{ctx: ctx, grpcConn: conn, grpcClient: daemon.NewStartedServiceClient(conn)}
	if _, err = client.MeasureNodeDelay("missing"); err == nil {
		t.Fatal("missing node must not fall back to default")
	}
	if delay, err := client.MeasureNodeDelay("node"); err != nil || delay != -2 {
		t.Fatalf("delay=%d err=%v", delay, err)
	}
	if got := attempts.Load(); got != 3 {
		t.Fatalf("expected three proxy requests, got %d", got)
	}
}
