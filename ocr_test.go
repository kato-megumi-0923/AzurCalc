package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"os"
	"path/filepath"
	"testing"
)

func TestLocalOriginalPNGs(t *testing.T) {
	dir := `C:\Users\yxljs\OneDrive\桌面\食物数据`
	files := []string{
		"种子1.png",
		"种子2.png",
		"种子3.png",
		"SnowShot_2026-12-01_20-35-28.png",
		"SnowShot_2026-12-01_20-37-06.png",
		"SnowShot_2026-12-01_20-37-16.png",
	}
	svc := InventoryService{}
	for _, name := range files {
		p := filepath.Join(dir, name)
		raw, err := os.ReadFile(p)
		if err != nil {
			t.Skipf("missing %s: %v", p, err)
		}
		img, _, _ := image.Decode(bytes.NewReader(raw))
		b := img.Bounds()
		res, err := svc.RecognizeImage("data:image/png;base64," + base64.StdEncoding.EncodeToString(raw))
		if err != nil {
			t.Fatalf("%s failed: %v", name, err)
		}
		t.Logf("=== %s (%dx%d): %d cells, %d items ===", name, b.Dx(), b.Dy(), res.CellsDetected, len(res.Items))
		for _, it := range res.Items {
			t.Logf("  R%dC%d: %s (★%d) ×%d  conf=%.3f", it.Row, it.Col, it.Name, it.Grade, it.Qty, it.Confidence)
		}
		if name == "SnowShot_2026-12-01_20-37-06.png" {
			found := map[string]int{}
			for _, it := range res.Items {
				found[it.Name] = it.Qty
			}
			if found["新鲜的兽肉"] != 1020 || found["新鲜的禽肉"] != 1464 {
				t.Fatalf("expected 新鲜的兽肉=1020 and 新鲜的禽肉=1464, got 兽肉=%d 禽肉=%d", found["新鲜的兽肉"], found["新鲜的禽肉"])
			}
		}
	}
}

func TestRecognizeMarketScreenshot(t *testing.T) {
	p := `C:\Users\yxljs\OneDrive\桌面\食物数据\行情.png`
	raw, err := os.ReadFile(p)
	if err != nil {
		t.Skipf("missing market shot: %v", err)
	}
	svc := InventoryService{}
	res, err := svc.RecognizeMarketImage("data:image/png;base64," + base64.StdEncoding.EncodeToString(raw))
	if err != nil {
		t.Fatalf("market OCR failed: %v", err)
	}
	t.Logf("TodayTags=%v  TomorrowTags=%v", res.TodayTags, res.TomorrowTags)
	if len(res.TodayTags) != 3 || len(res.TomorrowTags) != 3 {
		t.Fatalf("expected 3 today & 3 tomorrow tags, got today=%v tomorrow=%v", res.TodayTags, res.TomorrowTags)
	}
}

func TestSyncOnlineMarket(t *testing.T) {
	svc := InventoryService{}
	res, err := svc.SyncOnlineMarket()
	if err != nil {
		t.Fatalf("SyncOnlineMarket failed: %v", err)
	}
	t.Logf("Online Market date=%s mult=%.2f today=%v tomorrow=%v exactPrices=%d",
		res.Date, res.DefaultMult, res.TodayTags, res.TomorrowTags, len(res.ItemPrices))
	if len(res.TodayTags) == 0 || len(res.ItemPrices) == 0 {
		t.Fatalf("unexpected empty online market response")
	}
}
