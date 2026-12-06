package main

import (
	"bytes"
	"github.com/sagernet/sing-box/common/srs"
	"github.com/sagernet/sing-box/option"
	"github.com/sagernet/sing/common/json"
	"os"
	"path/filepath"
	"testing"
)

func TestImportRuleSetSourceAndBinary(t *testing.T) {
	source := []byte(`{"version":3,"rules":[{"domain_suffix":["example.test"]},{"type":"logical","mode":"and","rules":[{"ip_cidr":["192.0.2.0/24"]},{"network":["tcp"]}]}]}`)
	rules, err := json.UnmarshalExtended[option.PlainRuleSetCompat](source)
	if err != nil {
		t.Fatal(err)
	}
	var binary bytes.Buffer
	if err = srs.Write(&binary, rules.Options, 3); err != nil {
		t.Fatal(err)
	}
	var decoded [][]byte
	for _, data := range [][]byte{source, binary.Bytes()} {
		path := filepath.Join(t.TempDir(), "rules")
		os.WriteFile(path, data, 0600)
		var out bytes.Buffer
		if err = importRuleSet(path, &out); err != nil {
			t.Fatal(err)
		}
		decoded = append(decoded, out.Bytes())
	}
	if !bytes.Equal(decoded[0], decoded[1]) {
		t.Fatalf("source/binary semantics differ: %s / %s", decoded[0], decoded[1])
	}
}
func TestImportRuleSetRejectsInvalidAndUnsupported(t *testing.T) {
	for _, data := range []string{"broken", `{"version":100,"rules":[]}`, `{"version":3,"rules":[{"unknown_matcher":"x"}]}`} {
		path := filepath.Join(t.TempDir(), "bad")
		os.WriteFile(path, []byte(data), 0600)
		if err := importRuleSet(path, &bytes.Buffer{}); err == nil {
			t.Fatalf("accepted %s", data)
		}
	}
}
