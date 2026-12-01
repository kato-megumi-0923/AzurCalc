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
	pack, _ := loadOCRTemplates()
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
		if name == "种子1.png" && len(res.Items) < 8 {
			rgb := toRGBImg(img)
			for _, c := range detectBackpackGrid(rgb) {
				tpl, ncc, l1 := matchCellIcon(rgb, c, pack)
				qty := recognizeCellNumber(rgb, c, pack)
				g := countCellDiamonds(rgb, c)
				nm := ""
				if tpl != nil && len(tpl.Items) > 0 {
					nm = tpl.Items[0].Name
				}
				t.Logf("  [DBG 种子1] R%dC%d box=[%d,%d,%d,%d..%d] best=%s ncc=%.3f l1=%.3f ★=%d qty=%d", c.row, c.col, c.cx0, c.cy0, c.cx1, c.by0, c.by1, nm, ncc, l1, g, qty)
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
