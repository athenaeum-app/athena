package domain

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/athenaeum-app/athena/server/internal/db"
	"github.com/athenaeum-app/athena/server/internal/models"
)

type CanvasConversion struct {
	Node   *models.CanvasNode
	Moment *models.Moment
	Task   *models.TodoItem
}

var ErrCanvasSourceChanged = errors.New("canvas source changed")

// Keep the node ID so connectors survive. Both writes must succeed, otherwise
// retrying a failed conversion could create a second Moment or Task.
func ConvertCanvasNode(id, sourceKind, expectedContent, destination, authorID, title string) (*CanvasConversion, error) {
	tx, err := db.DB.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	node, err := readCanvasNode(tx, id)
	if err != nil {
		return nil, err
	}
	if node == nil {
		return nil, sql.ErrNoRows
	}
	if node.Kind != sourceKind || node.Content != expectedContent || strings.TrimSpace(node.Content) == "" {
		return nil, ErrCanvasSourceChanged
	}
	result := &CanvasConversion{Node: node}
	var targetKind, targetID string
	switch node.Kind {
	case models.CanvasNodeText:
		var exists int
		if err := tx.QueryRow(`SELECT 1 FROM archives WHERE id = ?`, destination).Scan(&exists); err != nil {
			return nil, err
		}
		result.Moment, err = insertMoment(tx, destination, authorID, title, node.Content, []string{})
		if err != nil {
			return nil, err
		}
		targetKind, targetID = models.CanvasNodeMomentRef, result.Moment.ID
	case models.CanvasNodeSticky:
		result.Task, err = insertTodoItem(tx, destination, node.Content, nil)
		if err != nil {
			return nil, err
		}
		if result.Task == nil {
			return nil, sql.ErrNoRows
		}
		targetKind, targetID = models.CanvasNodeTaskRef, result.Task.ID
	default:
		return nil, ErrCanvasSourceChanged
	}
	now := time.Now().UTC()
	if _, err := tx.Exec(`UPDATE canvas_nodes SET kind = ?, content = ?, updated_at = ? WHERE id = ?`, targetKind, targetID, now, id); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`UPDATE canvases SET updated_at = ? WHERE id = ?`, now, node.CanvasID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	node.Kind, node.Content, node.UpdatedAt = targetKind, targetID, now
	return result, nil
}
