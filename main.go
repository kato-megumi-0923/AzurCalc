package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

//go:embed web
var frontend embed.FS

type UserSettings struct {
	NormalPlots     int                `json:"normalPlots"`
	FertilePlots    int                `json:"fertilePlots"`
	PlotsSet        bool               `json:"plotsSet,omitempty"`
	FarmSpeedPct    float64            `json:"farmSpeedPct"`
	PlantPioneerPct float64            `json:"plantPioneerPct"`
	WaterPioneerPct float64            `json:"waterPioneerPct"`
	WaterSpeedPct   float64            `json:"waterSpeedPct"`
	SeedSavePct     float64            `json:"seedSavePct"`
	TechTool1       bool               `json:"techTool1"`
	TechTool2       bool               `json:"techTool2"`
	TechSoilLevel   int                `json:"techSoilLevel"`
	TechCookMaster  bool               `json:"techCookMaster"`
	TechCookTool1   bool               `json:"techCookTool1"`
	TechCookTool2   bool               `json:"techCookTool2"`
	HomeLevel       int                `json:"homeLevel"`
	CraftSpeedPct   float64            `json:"craftSpeedPct"`
	MarketBoosts    map[string]float64 `json:"marketBoosts"`
	MarketDate      string             `json:"marketDate,omitempty"`
	TodayMarketTags []string           `json:"todayMarketTags,omitempty"`
	TomorrowTags    []string           `json:"tomorrowMarketTags,omitempty"`
	Favorites       []string           `json:"favorites"`
	Inventory       map[string]int     `json:"inventory"`
	RecRarities     []string           `json:"recRarities"`
	RecRaritiesSet  bool               `json:"recRaritiesSet,omitempty"`
	RecBoostedOnly  bool               `json:"recBoostedOnly,omitempty"`
	InventoryJSON   string             `json:"inventoryJsonPath,omitempty"`
}

type SettingsService struct{}

func settingsPath() (string, error) {
	local := os.Getenv("LOCALAPPDATA")
	if local == "" {
		return "", fmt.Errorf("无法定位本机数据目录")
	}
	return filepath.Join(local, "AzurCalc", "settings.json"), nil
}

func legacySettingsPath() string {
	local := os.Getenv("LOCALAPPDATA")
	if local == "" {
		return ""
	}
	return filepath.Join(local, "HomesteadCalc", "settings.json")
}

func (SettingsService) Load() (UserSettings, error) {
	defaults := UserSettings{
		NormalPlots:   12,
		FertilePlots:  0,
		FarmSpeedPct:  0,
		CraftSpeedPct: 0,
		MarketBoosts:  map[string]float64{},
		Favorites:     []string{},
		Inventory:     map[string]int{},
	}
	path, err := settingsPath()
	if err != nil {
		return defaults, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if legacy := legacySettingsPath(); legacy != "" {
			raw, err = os.ReadFile(legacy)
		}
		if err != nil {
			return defaults, nil
		}
	}
	var loaded UserSettings
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return defaults, nil
	}
	if loaded.NormalPlots < 0 {
		loaded.NormalPlots = 0
	}
	if loaded.FertilePlots < 0 {
		loaded.FertilePlots = 0
	}
	if !loaded.PlotsSet && loaded.NormalPlots == 0 && loaded.FertilePlots == 0 {
		loaded.NormalPlots = defaults.NormalPlots
	}
	if loaded.MarketBoosts == nil {
		loaded.MarketBoosts = map[string]float64{}
	}
	if loaded.Favorites == nil {
		loaded.Favorites = []string{}
	}
	if loaded.Inventory == nil {
		loaded.Inventory = map[string]int{}
	}
	return loaded, nil
}

func (SettingsService) Save(cfg UserSettings) error {
	path, err := settingsPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0600)
}

func (SettingsService) OpenExternal(url string) error {
	if !strings.HasPrefix(url, "https://promilia.wiki/") {
		return fmt.Errorf("仅允许打开 promilia.wiki 资料链接")
	}
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}

func (InventoryService) ReadInventoryJSON(filePath string) (string, error) {
	p := strings.TrimSpace(strings.Trim(filePath, `"`))
	if p == "" {
		return "", fmt.Errorf("请先填写本地库存 JSON 文件路径")
	}
	if !strings.EqualFold(filepath.Ext(p), ".json") {
		return "", fmt.Errorf("仅支持读取 .json 文件")
	}
	info, err := os.Stat(p)
	if err != nil {
		return "", fmt.Errorf("无法访问文件: %w", err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("路径是文件夹，请指定具体的 .json 文件")
	}
	if info.Size() > 16*1024*1024 {
		return "", fmt.Errorf("JSON 文件过大（超过 16 MB）")
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return "", fmt.Errorf("读取文件失败: %w", err)
	}
	return string(raw), nil
}

func webSpring(spring ui.SpringOptions) (string, int64) {
	duration := spring.SettleTime()
	const steps = 36
	samples := make([]string, 0, steps+1)
	for index := 0; index < steps; index++ {
		progress := spring.Progress(duration * time.Duration(index) / steps)
		samples = append(samples, fmt.Sprintf("%.5f", progress))
	}
	samples = append(samples, "1")
	return "linear(" + strings.Join(samples, ",") + ")", duration.Milliseconds()
}

func preload() string {
	snappy, snappyDuration := webSpring(ui.Snappy.Spring)
	return fmt.Sprintf(
		"window.homesteadMotion = {snappy: %q, snappyDuration: %d};",
		snappy, snappyDuration,
	)
}

func main() {
	site, err := fs.Sub(frontend, "web")
	if err != nil {
		log.Fatal(err)
	}
	mygo.SetFrontend(site)
	mygo.App.SetName("星原计算器")
	mygo.Bind(SettingsService{})
	mygo.Bind(InventoryService{})
	mygo.App.WhenReady(func() {
		mygo.NewWindow(mygo.WindowOptions{
			Title:           "星原计算器 · AzurCalc",
			Width:           1380,
			Height:          900,
			MinWidth:        900,
			MinHeight:       640,
			StateKey:        "azur-calc",
			BackgroundColor: "#f3f5ee",
			URL:             "/",
			Page:            mygo.PageOptions{PreloadScript: preload()},
		})
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
