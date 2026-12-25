package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestRuleCacheReusesRulesWithoutRestoringOldSelection(t *testing.T) {
	var downloads atomic.Int32
	rules := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		downloads.Add(1)
		time.Sleep(400 * time.Millisecond)
		io.WriteString(w, `{"version":4,"rules":[{"domain_suffix":["example.invalid"]}]}`)
	}))
	defer rules.Close()
	cache := filepath.Join(t.TempDir(), "rule-cache.db")
	var durations []time.Duration
	for round := 0; round < 3; round++ {
		apiPort, proxyPort := freePolicyPort(t), freePolicyPort(t)
		ruleURL := rules.URL + "/cn.json"
		if round == 2 {
			ruleURL = rules.URL + "/changed.json"
		}
		content := fmt.Sprintf(`{"log":{"level":"error"},"inbounds":[{"type":"mixed","listen":"127.0.0.1","listen_port":%d}],"outbounds":[{"type":"direct","tag":"a"},{"type":"direct","tag":"b"},{"type":"selector","tag":"select","outbounds":["a","b"],"default":"a"}],"route":{"final":"select","rule_set":[{"type":"remote","tag":"cn","format":"source","url":%q}],"rules":[{"rule_set":["cn"],"outbound":"a"}]},"experimental":{"cache_file":{"enabled":true,"path":%q},"clash_api":{"external_controller":"127.0.0.1:%d","secret":"local-test-secret"}}}`, proxyPort, ruleURL, cache, apiPort)
		func() {
			began := time.Now()
			instance, cancel, err := create(writeConfig(t, content))
			if err != nil {
				t.Fatal(err)
			}
			defer cancel()
			defer instance.Close()
			if err = instance.Start(); err != nil {
				t.Fatal(err)
			}
			durations = append(durations, time.Since(began))
			expectedDownloads := int32(1)
			if round == 2 {
				expectedDownloads = 2
			}
			if downloads.Load() != expectedDownloads {
				t.Fatalf("round %d: downloads=%d, want %d", round, downloads.Load(), expectedDownloads)
			}
			client := &http.Client{Transport: &http.Transport{Proxy: nil}, Timeout: time.Second}
			defer client.CloseIdleConnections()
			api := func(method, path, body string) *http.Response {
				t.Helper()
				req, _ := http.NewRequest(method, fmt.Sprintf("http://127.0.0.1:%d%s", apiPort, path), strings.NewReader(body))
				req.Header.Set("Authorization", "Bearer local-test-secret")
				response, err := client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				if response.StatusCode >= 300 {
					response.Body.Close()
					t.Fatalf("API %s: %s", path, response.Status)
				}
				return response
			}
			response := api("GET", "/proxies/select", "")
			var selected struct {
				Now string `json:"now"`
			}
			err = json.NewDecoder(response.Body).Decode(&selected)
			response.Body.Close()
			if err != nil {
				t.Fatal(err)
			}
			if selected.Now != "a" {
				t.Fatalf("round %d: stale cached selection %q overrode the profile", round, selected.Now)
			}
			response = api("PUT", "/proxies/select", `{"name":"b"}`)
			response.Body.Close()
			// A ready listener must also forward real traffic, including on a warm start.
			destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "ready") }))
			defer destination.Close()
			proxyURL, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", proxyPort))
			through := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)}, Timeout: time.Second}
			defer through.CloseIdleConnections()
			response, err = through.Get(destination.URL)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(response.Body)
			response.Body.Close()
			if string(body) != "ready" {
				t.Fatalf("proxy did not forward: %s", body)
			}
		}()
	}
	t.Logf("real core startup with 400ms rule server: cold=%s warm=%s URL-change=%s", durations[0], durations[1], durations[2])
}
