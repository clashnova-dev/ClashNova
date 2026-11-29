package nodelinkpb

import (
	"fmt"

	"google.golang.org/protobuf/proto"
)

// MaxFrameBytes 是单帧的最大字节数。控制面帧都很小（心跳/握手），配置/流量帧在后续
// 阶段也走分块或走 HTTP 回落，这里给一个宽松但有界的上限，防止畸形对端撑爆内存。
const MaxFrameBytes = 1 << 20 // 1 MiB

// EncodeFrame 把一个命令及其 payload 消息打包成一帧的线缆字节。
// payload 为 nil 时（如 BYE 可不带体）只编码信封。
func EncodeFrame(command Command, requestID string, seq uint64, tsMS int64, payload proto.Message) ([]byte, error) {
	frame := &Frame{
		Command:   command,
		RequestId: requestID,
		Seq:       seq,
		TsMs:      tsMS,
	}
	if payload != nil {
		body, err := proto.Marshal(payload)
		if err != nil {
			return nil, fmt.Errorf("编码 %s payload: %w", command, err)
		}
		frame.Payload = body
	}
	return proto.Marshal(frame)
}

// DecodeFrame 解出一帧的信封。payload 的具体类型由调用方按 command 再用 UnmarshalPayload 解。
func DecodeFrame(data []byte) (*Frame, error) {
	if len(data) > MaxFrameBytes {
		return nil, fmt.Errorf("帧过大: %d 字节", len(data))
	}
	var frame Frame
	if err := proto.Unmarshal(data, &frame); err != nil {
		return nil, fmt.Errorf("解码帧: %w", err)
	}
	return &frame, nil
}

// UnmarshalPayload 把帧内 payload 解进调用方按 command 选好的消息。
func (f *Frame) UnmarshalPayload(into proto.Message) error {
	if err := proto.Unmarshal(f.GetPayload(), into); err != nil {
		return fmt.Errorf("解码 %s payload: %w", f.GetCommand(), err)
	}
	return nil
}
