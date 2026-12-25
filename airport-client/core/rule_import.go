package main

import (
	"bytes"
	"fmt"
	"io"
	"os"

	"github.com/sagernet/sing-box/common/srs"
	"github.com/sagernet/sing-box/option"
	"github.com/sagernet/sing/common/json"
)

// 规则集在受限子进程中解码；输出内联规则，特权服务无需读取用户指定路径。
func importRuleSet(path string, output io.Writer) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if len(data) > 8*1024*1024 {
		return fmt.Errorf("rule set too large")
	}
	var rules option.PlainRuleSetCompat
	if bytes.HasPrefix(data, []byte{'S', 'R', 'S'}) {
		rules, err = srs.Read(bytes.NewReader(data), true)
	} else {
		rules, err = json.UnmarshalExtended[option.PlainRuleSetCompat](bytes.TrimPrefix(data, []byte{0xef, 0xbb, 0xbf}))
	}
	if err != nil {
		return err
	}
	// 编译后的 AdGuard 匹配器不能无损还原，不能静默生成空匹配规则。
	var check func([]option.HeadlessRule) error
	check = func(items []option.HeadlessRule) error {
		for _, rule := range items {
			if len(rule.DefaultOptions.AdGuardDomain) > 0 {
				return fmt.Errorf("compiled AdGuard rules cannot be imported losslessly")
			}
			if err := check(rule.LogicalOptions.Rules); err != nil {
				return err
			}
		}
		return nil
	}
	if err := check(rules.Options.Rules); err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(rules)
}
