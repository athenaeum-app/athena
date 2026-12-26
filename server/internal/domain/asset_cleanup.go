package domain

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/athenaeum-app/athena/server/internal/db"
	"github.com/athenaeum-app/athena/server/internal/storage"
	"github.com/google/uuid"
)

const AssetGraceKey = "asset_grace_days"

// Each browser has its own local composer. Replacing one set must not
// release assets still in another browser's draft.
func SetDraftAssets(userID, deviceID string, ids []string) error {
	encoded, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	tx, err := db.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM draft_assets WHERE user_id=? AND device_id=?", userID, deviceID); err != nil {
		return err
	}
	if _, err = tx.Exec(`INSERT INTO draft_assets(user_id,device_id,asset_id)
		SELECT ?,?,id FROM assets WHERE id IN (SELECT value FROM json_each(?))`,
		userID, deviceID, string(encoded)); err != nil {
		return err
	}
	return tx.Commit()
}

var ErrAssetInUse = errors.New("asset is still in use")

type AssetCleanup struct {
	GraceDays     int   `json:"grace_days"`
	Unused        int   `json:"unused"`
	UnusedBytes   int64 `json:"unused_bytes"`
	Eligible      int   `json:"eligible"`
	EligibleBytes int64 `json:"eligible_bytes"`
	Deleted       int   `json:"deleted"`
	DeletedBytes  int64 `json:"deleted_bytes"`
	Failed        int   `json:"failed"`
}

func AssetGraceDays(value string) (int, error) {
	days, err := strconv.Atoi(value)
	if err != nil || days < 1 || days > 3650 {
		return 0, errors.New("enter a grace period of 1 to 3650 days")
	}
	return days, nil
}

func liveAssets(tx *sql.Tx) (map[string]bool, error) {
	rows, err := tx.Query(db.AssetContentSQL())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	live := map[string]bool{}
	for rows.Next() {
		var content string
		if err := rows.Scan(&content); err != nil {
			return nil, err
		}
		for _, id := range db.AssetIDs(content) {
			live[id] = true
		}
	}
	return live, rows.Err()
}

type storedAsset struct {
	id, path string
	size     int64
	since    sql.NullInt64
}

func storedAssets(tx *sql.Tx) ([]storedAsset, error) {
	rows, err := tx.Query("SELECT id,storage_path,size_bytes,unused_since FROM assets")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var assets []storedAsset
	for rows.Next() {
		var asset storedAsset
		if err := rows.Scan(&asset.id, &asset.path, &asset.size, &asset.since); err != nil {
			return nil, err
		}
		assets = append(assets, asset)
	}
	return assets, rows.Err()
}

func ReviewAssets(store *storage.LocalStorage, purge bool) (AssetCleanup, error) {
	return reviewAssets(store, purge, "")
}

func DeleteAsset(store *storage.LocalStorage, id string) error {
	if id == "" {
		return ErrAssetNotFound
	}
	_, err := reviewAssets(store, true, id)
	return err
}

// A preview starts timers but never removes anything. Explicit deletion
// bypasses the grace period only, never the live reference check.
func reviewAssets(store *storage.LocalStorage, purge bool, target string) (AssetCleanup, error) {
	var result AssetCleanup
	tx, err := db.DB.Begin()
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	// Acquire SQLite's writer lock before reading references. No concurrent
	// edit may commit between the scan and removing the underlying file.
	if _, err = tx.Exec("UPDATE assets SET unused_since=NULL WHERE 0"); err != nil {
		return result, err
	}
	var value string
	if err = tx.QueryRow("SELECT value FROM settings WHERE key=?", AssetGraceKey).Scan(&value); err != nil {
		return result, err
	}
	if result.GraceDays, err = AssetGraceDays(value); err != nil {
		return result, err
	}
	assets, err := storedAssets(tx)
	if err != nil {
		return result, err
	}
	if len(assets) == 0 && target == "" {
		return result, nil
	}
	live, err := liveAssets(tx)
	if err != nil {
		return result, err
	}
	paths := map[string]int{}
	for _, asset := range assets {
		paths[strings.ToLower(asset.path)]++
	}
	now := time.Now().UTC()
	cutoff := now.AddDate(0, 0, -result.GraceDays).Unix()
	for _, asset := range assets {
		if target != "" && asset.id != target {
			continue
		}
		// Only remove an unambiguous, flat storage name from our UUID-based store.
		unsafePath := paths[strings.ToLower(asset.path)] > 1 || !filepath.IsLocal(asset.path) ||
			filepath.Base(asset.path) != asset.path || len(asset.path) < 36 || uuid.Validate(asset.path[:36]) != nil
		if live[strings.ToLower(asset.id)] || unsafePath || len(asset.id) != 36 || uuid.Validate(asset.id) != nil {
			if target != "" {
				return result, ErrAssetInUse
			}
			if asset.since.Valid {
				if _, err = tx.Exec("UPDATE assets SET unused_since=NULL WHERE id=?", asset.id); err != nil {
					return result, err
				}
			}
			continue
		}
		if target == "" && !asset.since.Valid {
			if _, err = tx.Exec("UPDATE assets SET unused_since=? WHERE id=?", now.Unix(), asset.id); err != nil {
				return result, err
			}
		}
		eligible := asset.since.Valid && asset.since.Int64 <= cutoff
		if purge && (eligible || target != "") {
			if err = store.Delete(asset.path); err == nil {
				if _, err = tx.Exec("DELETE FROM assets WHERE id=?", asset.id); err != nil {
					return result, err
				}
				result.Deleted++
				result.DeletedBytes += asset.size
				continue
			}
			if target != "" {
				return result, err
			}
			result.Failed++
		}
		result.Unused++
		result.UnusedBytes += asset.size
		if eligible {
			result.Eligible++
			result.EligibleBytes += asset.size
		}
	}
	if target != "" && result.Deleted == 0 {
		return result, ErrAssetNotFound
	}
	return result, tx.Commit()
}
