package api_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/athenaeum-app/athena/server/internal/db"
	"github.com/athenaeum-app/athena/server/internal/domain"
)

const cleanupPath = "/api/v1/settings/asset-cleanup"

func TestDraftAssetsProtectedAcrossDevices(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	id := upload(t, env, "clip.mp4", "video")
	set := func(device string, ids ...string) {
		t.Helper()
		status, body := env.do(t, "PUT", "/api/v1/draft-assets", map[string]any{
			"device_id": strings.Repeat(device, 32), "asset_ids": append([]string{}, ids...),
		})
		if status != 204 {
			t.Fatal(status, body)
		}
	}
	set("a", id)
	set("b", id)
	set("a")
	cleanupSQL(t, "UPDATE assets SET unused_since=1")
	status, report := env.do(t, "POST", cleanupPath, nil)
	if status != 200 || report["unused"] != float64(0) {
		t.Fatal(status, report)
	}
	fetchAsset(t, env, id)
	set("b")
	status, report = env.do(t, "POST", cleanupPath, nil)
	if status != 200 || report["unused"] != float64(1) || report["eligible"] != float64(0) {
		t.Fatal(status, report)
	}
}

func cleanupSQL(t *testing.T, statement string, args ...any) {
	t.Helper()
	if _, err := db.DB.Exec(statement, args...); err != nil {
		t.Fatal(err)
	}
}

func TestSharedAssetCleanup(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	id := upload(t, env, "video.mp4", "video")
	asset, err := domain.GetAsset(id)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(domain.Config.UploadsPath, asset.StoragePath)
	url := "/api/v1/assets/" + id
	moment := mustCreateMoment(t, env, mustCreateArchive(t, env, "Journal"), "Clip", "[video]("+url+")")
	chat := send(t, env, "https://example.org"+url+"?download=1", "")
	check := func(method string, unused, eligible, deleted float64) {
		t.Helper()
		status, report := env.do(t, method, cleanupPath, nil)
		if status != 200 || report["unused"] != unused || report["unused_bytes"] != unused*5 ||
			report["eligible"] != eligible || report["eligible_bytes"] != eligible*5 ||
			report["deleted"] != deleted || report["deleted_bytes"] != deleted*5 || report["grace_days"] != float64(7) {
			t.Fatalf("%d %v", status, report)
		}
	}
	if status, _ := env.do(t, "DELETE", url, nil); status != 409 {
		t.Fatal(status)
	}
	env.do(t, "DELETE", "/api/v1/moments/"+moment, nil)
	check("POST", 0, 0, 0)
	env.do(t, "DELETE", "/api/v1/chat/"+chat["id"].(string), nil)
	cleanupSQL(t, "UPDATE assets SET created_at='2000-01-01'")
	check("POST", 1, 0, 0)
	cleanupSQL(t, "UPDATE assets SET unused_since=1")
	check("GET", 1, 1, 0)
	fetchAsset(t, env, id)
	// A short-lived reference between scans must restart the grace period.
	cleanupSQL(t, "INSERT INTO canvases(id) VALUES ('canvas')")
	cleanupSQL(t, "INSERT INTO canvas_nodes(id,canvas_id,kind,content) VALUES ('node','canvas','image',?)", url)
	var reset bool
	if err := db.DB.QueryRow("SELECT unused_since IS NULL FROM assets WHERE id=?", id).Scan(&reset); err != nil || !reset {
		t.Fatalf("canvas did not reset grace period: %v", err)
	}
	cleanupSQL(t, "DELETE FROM canvas_nodes")
	check("POST", 1, 0, 0)
	cleanupSQL(t, "UPDATE assets SET unused_since=1")
	check("POST", 0, 0, 1)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("asset on disk: %v", err)
	}
	if _, err := domain.GetAsset(id); err != domain.ErrAssetNotFound {
		t.Fatal(err)
	}
}

func TestAssetCleanupRechecksVersionsAndSettings(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	member := env.invite(t, "visitor")
	for _, method := range []string{"GET", "POST"} {
		if status, _ := member.do(t, method, cleanupPath, nil); status != 403 {
			t.Fatal(status)
		}
	}
	for _, value := range []string{"0", "-1", "1.5", "3651", "2"} {
		status, _ := env.do(t, "PATCH", "/api/v1/settings", map[string]any{"settings": map[string]string{"asset_grace_days": value}})
		if value == "2" && status != 200 || value != "2" && status != 400 {
			t.Fatalf("%s: %d", value, status)
		}
	}
	id := upload(t, env, "pic.jpg", "pic")
	cleanupSQL(t, "INSERT INTO projects(id,title) VALUES ('project','Book')")
	cleanupSQL(t, "INSERT INTO project_documents(id,project_id,kind) VALUES ('doc','project','document')")
	cleanupSQL(t, "INSERT INTO project_document_versions(id,document_id,title,body) VALUES ('version','doc','Draft',?)", "/api/v1/assets/"+strings.ReplaceAll(id, "-", "%2D"))
	cleanupSQL(t, "UPDATE assets SET unused_since=1")
	status, report := env.do(t, "POST", cleanupPath, nil)
	if status != 200 || report["grace_days"] != float64(2) || report["unused"] != float64(0) {
		t.Fatal(status, report)
	}
	fetchAsset(t, env, id)
}

func TestCleanupRetriesFailedRemoval(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	id := upload(t, env, "clip.mp4", "video")
	asset, err := domain.GetAsset(id)
	if err != nil {
		t.Fatal(err)
	}
	// A nonempty directory cannot be unlinked, even by a privileged test runner.
	path := filepath.Join(domain.Config.UploadsPath, asset.StoragePath)
	if err := os.Rename(path, path+".saved"); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(path, "child"), 0700); err != nil {
		t.Fatal(err)
	}
	cleanupSQL(t, "UPDATE assets SET unused_since=1")
	status, report := env.do(t, "POST", cleanupPath, nil)
	if status != 200 || report["failed"] != float64(1) || report["eligible"] != float64(1) {
		t.Fatal(status, report)
	}
	if err := os.Rename(path, path+".blocked"); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path+".saved", path); err != nil {
		t.Fatal(err)
	}
	status, report = env.do(t, "POST", cleanupPath, nil)
	if status != 200 || report["deleted"] != float64(1) {
		t.Fatal(status, report)
	}
}
