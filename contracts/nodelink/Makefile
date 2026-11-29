# 重新生成 node_link.proto 的 Go 代码。
#
# 依赖（都可 go install，无需系统 protoc——buf 自带 protobuf 编译器）：
#   go install github.com/bufbuild/buf/cmd/buf@v1.50.0
#   go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.6
# 并确保 $(go env GOPATH)/bin 在 PATH 中。
.PHONY: generate lint tidy
generate:
	buf generate

lint:
	buf lint

tidy:
	go mod tidy
