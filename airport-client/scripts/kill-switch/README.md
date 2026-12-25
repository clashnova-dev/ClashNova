# Kill Switch 发包回归

需要 Python 3、Cargo 和正在运行的 Docker：

```sh
python3 airport-client/scripts/kill-switch/run.py /tmp/kill-switch-results.json
```

脚本使用生产代码生成 nftables 规则，在临时 Docker 内部网络中执行 49 项检查，
不修改宿主机防火墙、路由或系统代理。仅测试客户端容器拥有 `NET_ADMIN`。
结束后清理本次创建的容器、网络和镜像。

覆盖 IPv4/IPv6 的 TCP、UDP、新建及已有连接、ICMP Echo、回环、内核出站、
显式绕过地址、TUN 源地址改走物理接口、规则替换失败和显式解除保护。

这是 Linux nftables 的真实发包验证。服务异常退出、心跳过期、重启恢复、
安装失败重试和就绪检查由 `tun-service` 的 Rust 单元测试覆盖。
macOS PF 的语法测试及 Windows 交叉编译不能替代相应系统上的实际断流测试。
