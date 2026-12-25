package main

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"time"

	"github.com/sagernet/sing-box/adapter"
	"github.com/sagernet/sing-box/daemon"
	M "github.com/sagernet/sing/common/metadata"
	"github.com/sagernet/sing/common/ntp"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/wrapperspb"
)

const delayService = "clashnova.NodeProbe"
const delayMethod = "/" + delayService + "/Measure"

// 在已有的本地命令通道返回本次请求的结果，不读写自动选路的历史记录。
func registerNodeProbe(server *grpc.Server, service *daemon.StartedService) {
	server.RegisterService(&grpc.ServiceDesc{
		ServiceName: delayService,
		HandlerType: (*daemon.StartedServiceServer)(nil),
		Methods:     []grpc.MethodDesc{{MethodName: "Measure", Handler: handleNodeProbe}},
	}, service)
}

func handleNodeProbe(srv any, ctx context.Context, decode func(any) error, interceptor grpc.UnaryServerInterceptor) (any, error) {
	var request wrapperspb.StringValue
	if err := decode(&request); err != nil {
		return nil, err
	}
	handler := func(ctx context.Context, req any) (any, error) {
		instance, err := srv.(*daemon.StartedService).WaitStartedInstance(ctx)
		if err != nil {
			return nil, err
		}
		tag := req.(*wrapperspb.StringValue).Value
		outbound, found := instance.Box().Outbound().Outbound(tag)
		if !found || tag == "" {
			return nil, status.Error(codes.NotFound, "unknown probe outbound")
		}
		// 同时绑定隧道和 RPC 的生命周期，切换订阅时停止旧请求。
		probe, cancel := context.WithCancel(instance.Context())
		defer cancel()
		stop := context.AfterFunc(ctx, cancel)
		defer stop()
		delay := measureNode(probe, outbound.DialContext, []string{
			"https://cp.cloudflare.com/generate_204",
			"https://www.gstatic.com/generate_204",
			"https://www.google.com/generate_204",
		}, 4*time.Second)
		if err := probe.Err(); err != nil {
			return nil, err
		}
		return wrapperspb.Int32(delay), nil
	}
	if interceptor == nil {
		return handler(ctx, &request)
	}
	return interceptor(ctx, &request, &grpc.UnaryServerInfo{Server: srv, FullMethod: delayMethod}, handler)
}

// 只通过指定节点拨号。拒绝重定向和非 204 响应，备用地址的延迟独立计时。
// -1 表示所有地址都超时，-2 表示存在明确的连接或 HTTP 错误。
func measureNode(ctx context.Context, dial func(context.Context, string, M.Socksaddr) (net.Conn, error), urls []string, timeout time.Duration) int32 {
	failure := int32(-1)
	for _, url := range urls {
		if ctx.Err() != nil {
			break
		}
		attempt, cancel := context.WithTimeout(ctx, timeout)
		req, err := http.NewRequestWithContext(attempt, http.MethodHead, url, nil)
		if err != nil {
			cancel()
			return -2
		}
		// net/http 的拨号上下文可能比请求活得更久，节点握手也必须受本次超时约束。
		transport := &http.Transport{
			DialContext: func(_ context.Context, network, addr string) (net.Conn, error) {
				return dial(attempt, network, M.ParseSocksaddr(addr))
			},
			TLSClientConfig:   &tls.Config{Time: ntp.TimeFuncFromContext(ctx), RootCAs: adapter.RootPoolFromContext(ctx)},
			DisableKeepAlives: true,
		}
		start := time.Now()
		response, err := transport.RoundTrip(req)
		if err == nil {
			response.Body.Close()
			cancel()
			if response.StatusCode == http.StatusNoContent {
				return max(1, int32(time.Since(start).Milliseconds()))
			}
			failure = -2
		} else {
			var netErr net.Error
			if !errors.Is(err, context.DeadlineExceeded) && !(errors.As(err, &netErr) && netErr.Timeout()) {
				failure = -2
			}
			cancel()
		}
	}
	return failure
}

func (c *CommandClient) MeasureNodeDelay(tag string) (int32, error) {
	return callWithResult(c, func(ctx context.Context, _ daemon.StartedServiceClient) (int32, error) {
		c.clientAccess.RLock()
		conn := c.grpcConn
		c.clientAccess.RUnlock()
		if conn == nil {
			return 0, net.ErrClosed
		}
		ctx, cancel := context.WithTimeout(ctx, 14*time.Second)
		defer cancel()
		var result wrapperspb.Int32Value
		err := conn.Invoke(ctx, delayMethod, wrapperspb.String(tag), &result)
		return result.Value, err
	})
}
