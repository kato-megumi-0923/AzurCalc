package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"syscall"
	"time"
)

type MarketRecognizeResult struct {
	TodayTags    []string `json:"todayTags"`
	TomorrowTags []string `json:"tomorrowTags"`
	RawText      string   `json:"rawText"`
}

type OnlineMarketResult struct {
	Date         string         `json:"date"`
	TodayTags    []string       `json:"todayTags"`
	TomorrowTags []string       `json:"tomorrowTags"`
	DefaultMult  float64        `json:"defaultMult"`
	ItemPrices   map[string]int `json:"itemPrices"`
	ItemPercents map[string]int `json:"itemPercents"`
}

const winOcrScript = `
param([string]$ImgPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1' })[0]
function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImgPath)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Write-Output $res.Text
`

var (
	multiCharMarketTags = []string{
		"丰盈玉米", "动物素材", "新月薯", "水灵瓜", "派派",
		"狼椒", "糖心包菜", "红茄", "脆心红萝", "金沙南瓜", "金麦",
	}
	singleCharMarketRe = regexp.MustCompile(`[「r\[【\(](木|皮|石|矿)[」\]】\)]`)
)

func extractMarketTagsFromSection(compact string) []string {
	seen := map[string]bool{}
	var out []string
	for _, tag := range multiCharMarketTags {
		if strings.Contains(compact, tag) && !seen[tag] {
			seen[tag] = true
			out = append(out, tag)
		}
	}
	for _, m := range singleCharMarketRe.FindAllStringSubmatch(compact, -1) {
		if len(m) > 1 && !seen[m[1]] {
			seen[m[1]] = true
			out = append(out, m[1])
		}
	}
	return out
}

func parseMarketText(raw string) ([]string, []string) {
	compact := strings.ReplaceAll(raw, " ", "")
	compact = strings.ReplaceAll(compact, "\r", "")
	compact = strings.ReplaceAll(compact, "\n", "")

	todayPart := compact
	tomorrowPart := ""
	if idx := strings.Index(compact, "明日预告"); idx >= 0 {
		todayPart = compact[:idx]
		tomorrowPart = compact[idx:]
	}
	return extractMarketTagsFromSection(todayPart), extractMarketTagsFromSection(tomorrowPart)
}

func (InventoryService) RecognizeMarketImage(dataURL string) (MarketRecognizeResult, error) {
	b64 := dataURL
	ext := ".png"
	if idx := strings.Index(b64, ","); idx >= 0 {
		header := b64[:idx]
		if strings.Contains(header, "jpeg") || strings.Contains(header, "jpg") {
			ext = ".jpg"
		}
		b64 = b64[idx+1:]
	}
	rawBytes, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return MarketRecognizeResult{}, fmt.Errorf("行情图片解码失败: %w", err)
	}

	tmpImg, err := os.CreateTemp("", "homestead-market-*"+ext)
	if err != nil {
		return MarketRecognizeResult{}, err
	}
	imgPath := tmpImg.Name()
	defer os.Remove(imgPath)
	if _, err := tmpImg.Write(rawBytes); err != nil {
		tmpImg.Close()
		return MarketRecognizeResult{}, err
	}
	tmpImg.Close()

	tmpPS, err := os.CreateTemp("", "homestead-ocr-*.ps1")
	if err != nil {
		return MarketRecognizeResult{}, err
	}
	psPath := tmpPS.Name()
	defer os.Remove(psPath)
	if _, err := tmpPS.WriteString(winOcrScript); err != nil {
		tmpPS.Close()
		return MarketRecognizeResult{}, err
	}
	tmpPS.Close()

	cmd := exec.Command("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", psPath, "-ImgPath", imgPath)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	outBytes, err := cmd.CombinedOutput()
	if err != nil {
		return MarketRecognizeResult{}, fmt.Errorf("Windows OCR 执行失败: %v (%s)", err, string(outBytes))
	}

	rawText := strings.TrimSpace(string(outBytes))
	today, tomorrow := parseMarketText(rawText)
	return MarketRecognizeResult{
		TodayTags:    today,
		TomorrowTags: tomorrow,
		RawText:      rawText,
	}, nil
}

func splitEventTags(s string) []string {
	var out []string
	for _, part := range strings.FieldsFunc(s, func(r rune) bool {
		return r == '、' || r == ',' || r == '，' || r == ' '
	}) {
		p := strings.TrimSpace(part)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func (InventoryService) SyncOnlineMarket() (OnlineMarketResult, error) {
	client := &http.Client{Timeout: 12 * time.Second}
	req, err := http.NewRequest("GET", "https://promilia.wiki/api/home/v1/market", nil)
	if err != nil {
		return OnlineMarketResult{}, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 HomesteadCalc/2.0")
	resp, err := client.Do(req)
	if err != nil {
		return OnlineMarketResult{}, fmt.Errorf("联网获取行情失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return OnlineMarketResult{}, fmt.Errorf("行情接口返回状态 %d", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return OnlineMarketResult{}, err
	}

	var apiResp struct {
		Status   string `json:"status"`
		Snapshot struct {
			Date          string `json:"date"`
			TodayEvent    string `json:"todayEvent"`
			TomorrowEvent string `json:"tomorrowEvent"`
			Prices        []struct {
				ItemID          string `json:"itemId"`
				MarketPercent   int    `json:"marketPercent"`
				CalculatedPrice int    `json:"calculatedPrice"`
			} `json:"prices"`
		} `json:"snapshot"`
	}
	if err := json.Unmarshal(body, &apiResp); err != nil {
		return OnlineMarketResult{}, fmt.Errorf("行情数据解析失败: %w", err)
	}

	itemPrices := map[string]int{}
	itemPercents := map[string]int{}
	defaultMult := 1.35
	for _, p := range apiResp.Snapshot.Prices {
		if p.ItemID == "" {
			continue
		}
		if p.CalculatedPrice > 0 {
			itemPrices[p.ItemID] = p.CalculatedPrice
		}
		if p.MarketPercent > 0 {
			itemPercents[p.ItemID] = p.MarketPercent
			defaultMult = 1.0 + float64(p.MarketPercent)/100.0
		}
	}

	return OnlineMarketResult{
		Date:         apiResp.Snapshot.Date,
		TodayTags:    splitEventTags(apiResp.Snapshot.TodayEvent),
		TomorrowTags: splitEventTags(apiResp.Snapshot.TomorrowEvent),
		DefaultMult:  defaultMult,
		ItemPrices:   itemPrices,
		ItemPercents: itemPercents,
	}, nil
}
