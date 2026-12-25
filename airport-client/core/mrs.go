package main

// MRS v1 的线格式见 Mihomo rules/provider/mrs_reader.go。
// 只解码数据，不加载 Mihomo 内核；所有长度先检查，再分配内存。
import (
	"bytes"
	"encoding/binary"
	stdjson "encoding/json"
	"fmt"
	"io"
	"net/netip"
	"os"
	"strings"
	"unicode/utf8"

	"github.com/klauspost/compress/zstd"
	"go4.org/netipx"
)

const maxMrsBytes = 16 * 1024 * 1024
const maxMrsRules = 100000

type mrsPayload struct {
	Behavior string   `json:"behavior"`
	Payload  []string `json:"payload"`
}

func decodeMrsFile(path string, stdout io.Writer) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 2*1024*1024+1))
	if err != nil {
		return err
	}
	payload, err := decodeMrs(raw)
	if err != nil {
		return err
	}
	return stdjson.NewEncoder(stdout).Encode(payload)
}
func decodeMrs(raw []byte) (mrsPayload, error) {
	result := mrsPayload{}
	if len(raw) > 2*1024*1024 {
		return result, fmt.Errorf("MRS input too large")
	}
	decoder, err := zstd.NewReader(bytes.NewReader(raw), zstd.WithDecoderMaxMemory(maxMrsBytes), zstd.WithDecoderConcurrency(1))
	if err != nil {
		return result, err
	}
	defer decoder.Close()
	data, err := io.ReadAll(io.LimitReader(decoder, maxMrsBytes+1))
	if err != nil {
		return result, err
	}
	if len(data) > maxMrsBytes {
		return result, fmt.Errorf("MRS expansion too large")
	}
	r := bytes.NewReader(data)
	var header [5]byte
	if _, err = io.ReadFull(r, header[:]); err != nil {
		return result, err
	}
	if string(header[:4]) != "MRS\x01" || header[4] > 1 {
		return result, fmt.Errorf("invalid MRS header")
	}
	result.Behavior = []string{"domain", "ipcidr"}[header[4]]
	count, err := mrsLength(r, maxMrsRules)
	if err != nil {
		return result, err
	}
	extra, err := mrsLength(r, r.Len())
	if err != nil {
		return result, err
	}
	if _, err = r.Seek(int64(extra), io.SeekCurrent); err != nil {
		return result, err
	}
	version, err := r.ReadByte()
	if err != nil || version != 1 {
		return result, fmt.Errorf("invalid MRS data version")
	}
	if result.Behavior == "domain" {
		result.Payload, err = mrsDomains(r)
	} else {
		result.Payload, err = mrsNetworks(r)
	}
	if err != nil {
		return result, err
	}
	// 原始 count 在去重、IP 合并前统计，不能要求与展开条数相等。
	if count == 0 || len(result.Payload) == 0 || r.Len() != 0 {
		return result, fmt.Errorf("invalid MRS body")
	}
	return result, nil
}
func mrsLength(r *bytes.Reader, maximum int) (int, error) {
	var n int64
	if err := binary.Read(r, binary.BigEndian, &n); err != nil {
		return 0, err
	}
	if n < 0 || n > int64(maximum) {
		return 0, fmt.Errorf("invalid MRS length")
	}
	return int(n), nil
}
func mrsBitmap(r *bytes.Reader) ([]uint64, error) {
	n, err := mrsLength(r, r.Len()/8)
	if err != nil {
		return nil, err
	}
	values := make([]uint64, n)
	if err := binary.Read(r, binary.BigEndian, values); err != nil {
		return nil, err
	}
	return values, nil
}
func mrsBit(bitmap []uint64, i int) bool {
	return i >= 0 && i/64 < len(bitmap) && bitmap[i/64]&(uint64(1)<<uint(i%64)) != 0
}
func mrsDomains(r *bytes.Reader) ([]string, error) {
	leaves, err := mrsBitmap(r)
	if err != nil {
		return nil, err
	}
	edges, err := mrsBitmap(r)
	if err != nil {
		return nil, err
	}
	n, err := mrsLength(r, r.Len())
	if err != nil {
		return nil, err
	}
	if n == 0 || n > 2*1024*1024 {
		return nil, fmt.Errorf("invalid MRS domain labels")
	}
	labels := make([]byte, n)
	if _, err = io.ReadFull(r, labels); err != nil {
		return nil, err
	}
	// LOUDS 按广度优先编号，每个 0 是一条边，1 表示当前节点的子节点结束。
	parents := make([]int, n+1)
	bit, child := 0, 1
	for parent := 0; parent <= n; parent++ {
		if parent >= child {
			return nil, fmt.Errorf("unreachable MRS trie node")
		}
		for {
			if bit >= len(edges)*64 {
				return nil, fmt.Errorf("truncated MRS trie")
			}
			end := mrsBit(edges, bit)
			bit++
			if end {
				break
			}
			if child > n {
				return nil, fmt.Errorf("invalid MRS trie edges")
			}
			parents[child] = parent
			child++
		}
	}
	if child != n+1 || mrsBit(leaves, 0) || len(leaves)*64 < n+1 {
		return nil, fmt.Errorf("invalid MRS trie")
	}
	result := make([]string, 0)
	payloadBytes := 0
	for node := 1; node <= n; node++ {
		if !mrsBit(leaves, node) {
			continue
		}
		key := make([]byte, 0, 64)
		for cursor := node; cursor > 0; cursor = parents[cursor] {
			key = append(key, labels[cursor-1])
			if len(key) > 4096 {
				return nil, fmt.Errorf("MRS domain too long")
			}
		}
		// trie 按 Unicode rune 反转后存储 UTF-8；沿父节点回溯还原字节顺序再反转 rune。
		for i, j := 0, len(key)-1; i < j; i, j = i+1, j-1 {
			key[i], key[j] = key[j], key[i]
		}
		if !utf8.Valid(key) {
			return nil, fmt.Errorf("invalid MRS domain UTF-8")
		}
		runes := []rune(string(key))
		for i, j := 0, len(runes)-1; i < j; i, j = i+1, j-1 {
			runes[i], runes[j] = runes[j], runes[i]
		}
		domain := strings.TrimPrefix(string(runes), "+")
		if strings.ContainsAny(domain, "\r\n,\x00") {
			return nil, fmt.Errorf("invalid MRS domain")
		}
		payloadBytes += len(domain) + 4
		if payloadBytes > maxMrsBytes {
			return nil, fmt.Errorf("MRS domain payload too large")
		}
		result = append(result, domain)
		if len(result) > maxMrsRules {
			return nil, fmt.Errorf("too many MRS rules")
		}
	}
	return result, nil
}
func mrsNetworks(r *bytes.Reader) ([]string, error) {
	n, err := mrsLength(r, r.Len()/32)
	if err != nil {
		return nil, err
	}
	result := make([]string, 0, n)
	for i := 0; i < n; i++ {
		var a, b [16]byte
		if _, err = io.ReadFull(r, a[:]); err != nil {
			return nil, err
		}
		if _, err = io.ReadFull(r, b[:]); err != nil {
			return nil, err
		}
		span := netipx.IPRangeFrom(netip.AddrFrom16(a).Unmap(), netip.AddrFrom16(b).Unmap())
		if !span.IsValid() {
			return nil, fmt.Errorf("invalid MRS IP range")
		}
		for _, prefix := range span.Prefixes() {
			result = append(result, prefix.String())
			if len(result) > maxMrsRules {
				return nil, fmt.Errorf("too many MRS networks")
			}
		}
	}
	return result, nil
}
