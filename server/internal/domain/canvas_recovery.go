package domain

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/athenaeum-app/athena/server/internal/db"
	"github.com/athenaeum-app/athena/server/internal/models"
)

type CanvasSnapshot struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	NodeCount int        `json:"node_count"`
	EdgeCount int        `json:"edge_count"`
	UpdatedAt time.Time  `json:"updated_at"`
	DeletedAt *time.Time `json:"deleted_at,omitempty"`
	AuditID   int64      `json:"audit_id,omitempty"`
}

var (
	ErrCanvasConflict = errors.New("a canvas, node or connection with this ID already exists")
	ErrCanvasSnapshot = errors.New("incomplete canvas snapshot")
)

// Only a canvas.delete entry contains the full Canvas before deletion. Keep
// each deletion separately so a second deletion cannot hide an older version.
func DeletedCanvases(ctx context.Context) ([]CanvasSnapshot, error) {
	rows, err := db.DB.QueryContext(ctx, `
		SELECT id, target_id, created_at, details FROM audit_log
		WHERE action='canvas.delete' AND target_type='CANVAS' AND details IS NOT NULL
		AND NOT EXISTS (SELECT 1 FROM canvases WHERE id=audit_log.target_id)
		ORDER BY id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CanvasSnapshot{}
	for rows.Next() {
		var snapshot CanvasSnapshot
		var data []byte
		if err := rows.Scan(&snapshot.AuditID, &snapshot.ID, &snapshot.DeletedAt, &data); err != nil {
			return nil, err
		}
		var canvas models.Canvas
		if json.Unmarshal(data, &canvas) != nil || !validSnapshot(snapshot.ID, &canvas) {
			continue
		}
		snapshot.Title, snapshot.UpdatedAt = canvas.Title, canvas.UpdatedAt
		snapshot.NodeCount, snapshot.EdgeCount = len(canvas.Nodes), len(canvas.Edges)
		out = append(out, snapshot)
	}
	return out, rows.Err()
}

func MissingCanvases(ctx context.Context, backup *sql.DB) ([]CanvasSnapshot, error) {
	live, err := db.DB.QueryContext(ctx, "SELECT id FROM canvases")
	if err != nil {
		return nil, err
	}
	defer live.Close()
	existing := make(map[string]bool)
	for live.Next() {
		var id string
		if err := live.Scan(&id); err != nil {
			return nil, err
		}
		existing[id] = true
	}
	if err := live.Err(); err != nil {
		return nil, err
	}
	rows, err := backup.QueryContext(ctx, `
		SELECT id, title, updated_at,
			(SELECT count(*) FROM canvas_nodes WHERE canvas_id=canvases.id),
			(SELECT count(*) FROM canvas_edges WHERE canvas_id=canvases.id)
		FROM canvases ORDER BY updated_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CanvasSnapshot{}
	for rows.Next() {
		var snapshot CanvasSnapshot
		if err := rows.Scan(&snapshot.ID, &snapshot.Title, &snapshot.UpdatedAt, &snapshot.NodeCount, &snapshot.EdgeCount); err != nil {
			return nil, err
		}
		if !existing[snapshot.ID] {
			out = append(out, snapshot)
		}
	}
	return out, rows.Err()
}

func ReadCanvasSnapshot(ctx context.Context, id string, auditID int64, backup *sql.DB) (*models.Canvas, error) {
	var canvas *models.Canvas
	if backup != nil {
		var err error
		canvas, err = getCanvasFrom(backup, id)
		if err != nil || canvas == nil {
			return nil, err
		}
	} else {
		var data []byte
		err := db.DB.QueryRowContext(ctx, `
			SELECT details FROM audit_log
			WHERE id=? AND target_id=? AND action='canvas.delete' AND target_type='CANVAS'`, auditID, id).Scan(&data)
		if err == sql.ErrNoRows {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if json.Unmarshal(data, &canvas) != nil {
			return nil, ErrCanvasSnapshot
		}
	}
	if !validSnapshot(id, canvas) {
		return nil, ErrCanvasSnapshot
	}
	return canvas, nil
}

// SQLite's edge foreign keys only check that nodes exist. They do not
// enforce that the endpoints belong to the Canvas being restored.
func validSnapshot(id string, canvas *models.Canvas) bool {
	if canvas == nil || id == "" || canvas.ID != id || canvas.Nodes == nil || canvas.Edges == nil {
		return false
	}
	nodes := make(map[string]bool, len(canvas.Nodes))
	for _, node := range canvas.Nodes {
		if node.CanvasID != id || node.ID == "" || nodes[node.ID] {
			return false
		}
		nodes[node.ID] = true
	}
	for _, edge := range canvas.Edges {
		if edge.CanvasID != id || edge.ID == "" || !nodes[edge.FromNode] || !nodes[edge.ToNode] {
			return false
		}
	}
	return true
}

// Keep the original IDs so Embeds and connections work again. Any collision
// aborts the entire restore, including one introduced after the preview.
func RecoverCanvas(ctx context.Context, canvas *models.Canvas) error {
	if canvas == nil || !validSnapshot(canvas.ID, canvas) {
		return ErrCanvasSnapshot
	}
	tx, err := db.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	insert := func(statement string, values ...any) error {
		result, err := tx.ExecContext(ctx, statement+" ON CONFLICT(id) DO NOTHING", values...)
		if err != nil {
			return err
		}
		count, err := result.RowsAffected()
		if err == nil && count == 0 {
			return ErrCanvasConflict
		}
		return err
	}
	// Match ON DELETE SET NULL when the original author no longer exists.
	err = tx.QueryRowContext(ctx, `INSERT INTO canvases (id,title,author_id,created_at,updated_at)
		VALUES (?,?,(SELECT id FROM users WHERE id=?),?,?)
		ON CONFLICT(id) DO NOTHING RETURNING author_id`,
		canvas.ID, canvas.Title, canvas.AuthorID, canvas.CreatedAt, canvas.UpdatedAt).Scan(&canvas.AuthorID)
	if err == sql.ErrNoRows {
		return ErrCanvasConflict
	}
	if err != nil {
		return err
	}
	for _, node := range canvas.Nodes {
		if err := insert(`INSERT INTO canvas_nodes
			(id,canvas_id,kind,x,y,w,h,z_order,content,style,created_at,updated_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, node.ID, canvas.ID, node.Kind, node.X, node.Y, node.W, node.H,
			node.ZOrder, node.Content, node.Style, node.CreatedAt, node.UpdatedAt); err != nil {
			return err
		}
	}
	for _, edge := range canvas.Edges {
		if err := insert(`INSERT INTO canvas_edges (id,canvas_id,from_node,to_node,created_at)
			VALUES (?,?,?,?,?)`, edge.ID, canvas.ID, edge.FromNode, edge.ToNode, edge.CreatedAt); err != nil {
			return err
		}
	}
	return tx.Commit()
}
