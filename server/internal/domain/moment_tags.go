package domain

import (
	"database/sql"
	"errors"
	"time"

	"github.com/athenaeum-app/athena/server/internal/db"
)

// Returning only changed pairs lets Undo preserve pre-existing associations
// and unrelated edits made between the two requests.
type MomentTagChange struct {
	MomentID string `json:"moment_id"`
	TagID    string `json:"tag_id"`
	Added    bool   `json:"added"`
}

var (
	ErrMomentTagMissing = errors.New("a selected moment or tag no longer exists")
	ErrMomentTagDenied  = errors.New("not allowed to edit all selected moments")
)

func ApplyMomentTags(changes []MomentTagChange, canEdit func(authorID string) bool) ([]MomentTagChange, error) {
	tx, err := db.DB.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	checkedMoments := make(map[string]bool)
	checkedTags := make(map[string]bool)
	updated := make(map[string]bool)
	applied := make([]MomentTagChange, 0, len(changes))
	for _, change := range changes {
		if !checkedMoments[change.MomentID] {
			var author sql.NullString
			err = tx.QueryRow("SELECT author_id FROM moments WHERE id = ? AND deleted_at IS NULL", change.MomentID).Scan(&author)
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrMomentTagMissing
			}
			if err != nil {
				return nil, err
			}
			if !canEdit(author.String) {
				return nil, ErrMomentTagDenied
			}
			checkedMoments[change.MomentID] = true
		}
		if !checkedTags[change.TagID] {
			var exists bool
			if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM tags WHERE id = ?)", change.TagID).Scan(&exists); err != nil {
				return nil, err
			}
			if !exists {
				return nil, ErrMomentTagMissing
			}
			checkedTags[change.TagID] = true
		}
		statement := "DELETE FROM moment_tags WHERE moment_id = ? AND tag_id = ?"
		if change.Added {
			statement = "INSERT INTO moment_tags (moment_id, tag_id) VALUES (?, ?) ON CONFLICT DO NOTHING"
		}
		result, err := tx.Exec(statement, change.MomentID, change.TagID)
		if err != nil {
			return nil, err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}
		if count > 0 {
			applied = append(applied, change)
			updated[change.MomentID] = true
		}
	}
	// An editor opened before this batch must hit its usual If-Match
	// conflict instead of silently writing back the previous tag set.
	now := time.Now().UTC()
	for id := range updated {
		if _, err := tx.Exec("UPDATE moments SET updated_at = ? WHERE id = ?", now, id); err != nil {
			return nil, err
		}
	}
	return applied, tx.Commit()
}
