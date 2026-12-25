package main

import (
	"bytes"
	"encoding/binary"
	"net/netip"
	"reflect"
	"sort"
	"testing"

	"github.com/klauspost/compress/zstd"
)

func mrsFixture(t *testing.T, behavior byte, body []byte) []byte {
	t.Helper()
	var raw bytes.Buffer
	raw.WriteString("MRS\x01")
	raw.WriteByte(behavior)
	binary.Write(&raw, binary.BigEndian, int64(3))
	binary.Write(&raw, binary.BigEndian, int64(0))
	raw.Write(body)
	w, err := zstd.NewWriter(nil)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	return w.EncodeAll(raw.Bytes(), nil)
}
func TestMrsIpRangesAndMalformedData(t *testing.T) {
	var body bytes.Buffer
	body.WriteByte(1)
	binary.Write(&body, binary.BigEndian, int64(2))
	for _, ip := range []string{"192.0.2.0", "192.0.2.255", "2001:db8::", "2001:db8::ffff"} {
		a := netip.MustParseAddr(ip).As16()
		body.Write(a[:])
	}
	raw := mrsFixture(t, 1, body.Bytes())
	result, err := decodeMrs(raw)
	if err != nil || result.Behavior != "ipcidr" || !reflect.DeepEqual(result.Payload, []string{"192.0.2.0/24", "2001:db8::/112"}) {
		t.Fatalf("%+v %v", result, err)
	}
	for _, invalid := range [][]byte{raw[:len(raw)/2], mrsFixture(t, 2, body.Bytes()), mrsFixture(t, 1, []byte{2}), mrsFixture(t, 1, []byte{1, 255, 255, 255, 255, 255, 255, 255, 255}), append(raw, 1, 2, 3)} {
		if _, err := decodeMrs(invalid); err == nil {
			t.Fatal("accepted invalid MRS")
		}
	}
}
func TestMrsDomainLoudsPreservesExactSuffixWildcardAndUnicode(t *testing.T) {
	type trieNode struct {
		children map[byte]*trieNode
		leaf     bool
	}
	root := &trieNode{children: map[byte]*trieNode{}}
	keys := []string{"example.com", "+.example.com", "*.example.org", "测试.example"}
	for _, key := range keys {
		runes := []rune(key)
		for i, j := 0, len(runes)-1; i < j; i, j = i+1, j-1 {
			runes[i], runes[j] = runes[j], runes[i]
		}
		node := root
		for _, b := range []byte(string(runes)) {
			if node.children[b] == nil {
				node.children[b] = &trieNode{children: map[byte]*trieNode{}}
			}
			node = node.children[b]
		}
		node.leaf = true
	}
	queue := []*trieNode{root}
	var leaves, edges []uint64
	var labels []byte
	set := func(bits *[]uint64, index int, on bool) {
		for len(*bits) <= index/64 {
			*bits = append(*bits, 0)
		}
		if on {
			(*bits)[index/64] |= 1 << uint(index%64)
		}
	}
	bit := 0
	for i := 0; i < len(queue); i++ {
		node := queue[i]
		set(&leaves, i, node.leaf)
		var children []int
		for key := range node.children {
			children = append(children, int(key))
		}
		sort.Ints(children)
		for _, key := range children {
			queue = append(queue, node.children[byte(key)])
			labels = append(labels, byte(key))
			set(&edges, bit, false)
			bit++
		}
		set(&edges, bit, true)
		bit++
	}
	var body bytes.Buffer
	body.WriteByte(1)
	for _, bits := range [][]uint64{leaves, edges} {
		binary.Write(&body, binary.BigEndian, int64(len(bits)))
		binary.Write(&body, binary.BigEndian, bits)
	}
	binary.Write(&body, binary.BigEndian, int64(len(labels)))
	body.Write(labels)
	result, err := decodeMrs(mrsFixture(t, 0, body.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(result.Payload)
	want := []string{"example.com", ".example.com", "*.example.org", "测试.example"}
	sort.Strings(want)
	if !reflect.DeepEqual(result.Payload, want) {
		t.Fatalf("got %v", result.Payload)
	}
}
