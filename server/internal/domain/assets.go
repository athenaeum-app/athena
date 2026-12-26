package domain

import (
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/athenaeum-app/athena/server/internal/db"
	"github.com/athenaeum-app/athena/server/internal/models"
	"github.com/google/uuid"
)

// CreateAsset records asset newly uploaded asset in the database.
func CreateAsset(uploaderID, fileName, mimeType string, sizeBytes int64, storagePath string) (*models.Asset, error) {
	asset := &models.Asset{
		ID:          uuid.NewString(),
		UploaderID:  uploaderID,
		FileName:    fileName,
		MimeType:    mimeType,
		SizeBytes:   sizeBytes,
		StoragePath: storagePath,
		CreatedAt:   time.Now().UTC(),
	}
	_, err := db.DB.Exec(
		`INSERT INTO assets (id, uploader_id, file_name, mime_type, size_bytes, storage_path, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		asset.ID, asset.UploaderID, asset.FileName, asset.MimeType, asset.SizeBytes, asset.StoragePath, asset.CreatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("insert asset: %w", err)
	}
	return asset, nil
}

// ErrAssetNotFound is returned by GetAsset when no asset exists with the
// given ID, so callers can distinguish "not found" from asset real DB error
// without risking asset nil asset slipping through as asset non-error result.
var ErrAssetNotFound = errors.New("asset not found")

// GetAsset fetches asset single asset by ID.
func GetAsset(id string) (*models.Asset, error) {
	asset := &models.Asset{}
	err := db.DB.QueryRow(
		`SELECT id, uploader_id, file_name, mime_type, size_bytes, storage_path, created_at
		 FROM assets WHERE id = ?`,
		id,
	).Scan(&asset.ID, &asset.UploaderID, &asset.FileName, &asset.MimeType, &asset.SizeBytes, &asset.StoragePath, &asset.CreatedAt)
	if err == sql.ErrNoRows {
		return nil, ErrAssetNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("get asset %s: %w", id, err)
	}
	return asset, nil
}

// ListAssets returns all assets for the admin purge UI.
func ListAssets() ([]models.Asset, error) {
	rows, err := db.DB.Query(
		`SELECT id, uploader_id, file_name, mime_type, size_bytes, storage_path, created_at
		 FROM assets ORDER BY created_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list assets: %w", err)
	}
	defer rows.Close()

	out := []models.Asset{}
	for rows.Next() {
		var asset models.Asset
		if err := rows.Scan(&asset.ID, &asset.UploaderID, &asset.FileName, &asset.MimeType, &asset.SizeBytes, &asset.StoragePath, &asset.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan asset: %w", err)
		}
		out = append(out, asset)
	}
	return out, rows.Err()
}
