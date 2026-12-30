package domain

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/athenaeum-app/athena/server/internal/db"
	"github.com/athenaeum-app/athena/server/internal/models"
	"github.com/google/uuid"
)

var ErrInvalidCollection = errors.New("invalid canvas nodes or connections")

type CanvasCollection struct {
	CanvasID string `json:"canvas_id"`
	Title    string `json:"title"`
	Nodes    []struct {
		Kind    string  `json:"kind"`
		Content string  `json:"content"`
		X       float64 `json:"x"`
		Y       float64 `json:"y"`
		W       float64 `json:"w"`
		H       float64 `json:"h"`
	} `json:"nodes"`
	Edges []struct {
		From *int `json:"from"`
		To   *int `json:"to"`
	} `json:"edges"`
}

// CollectCanvas commits a whole selection together. Edge indexes refer only
// to this batch so an edge cannot reach a node on a different Canvas.
func CollectCanvas(ctx context.Context, collection CanvasCollection, authorID string) (*models.Canvas, error) {
	if len(collection.Nodes) == 0 {
		return nil, ErrInvalidCollection
	}
	tx, err := db.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := time.Now().UTC()
	canvasID := collection.CanvasID
	var zOrder int
	if canvasID == "" {
		canvasID = uuid.NewString()
		if _, err := tx.ExecContext(ctx, `INSERT INTO canvases (id, title, author_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?)`, canvasID, collection.Title, authorID, now, now); err != nil {
			return nil, err
		}
	} else {
		result, err := tx.ExecContext(ctx, `UPDATE canvases SET updated_at=? WHERE id=?`, now, canvasID)
		if err != nil {
			return nil, err
		}
		if count, err := result.RowsAffected(); err != nil || count == 0 {
			return nil, err
		}
		if err := tx.QueryRowContext(ctx, `SELECT coalesce(max(z_order)+1,0) FROM canvas_nodes WHERE canvas_id=?`, canvasID).Scan(&zOrder); err != nil {
			return nil, err
		}
	}
	insertNode, err := tx.PrepareContext(ctx, `INSERT INTO canvas_nodes
		(id, canvas_id, kind, x, y, w, h, z_order, content, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return nil, err
	}
	defer insertNode.Close()
	ids := make([]string, len(collection.Nodes))
	for i, node := range collection.Nodes {
		if !allowedCanvasKinds[node.Kind] || node.W <= 0 || node.H <= 0 || strings.TrimSpace(node.Content) == "" {
			return nil, ErrInvalidCollection
		}
		if node.Kind == models.CanvasNodeCanvasRef && node.Content == canvasID {
			return nil, ErrInvalidCollection
		}
		if node.Kind == models.CanvasNodeAgendaRef && node.Content != "tasks" && node.Content != "projects" && node.Content != "all" {
			return nil, ErrInvalidCollection
		}
		ids[i] = uuid.NewString()
		if _, err := insertNode.ExecContext(ctx, ids[i], canvasID, node.Kind, node.X, node.Y, node.W, node.H, zOrder+i, node.Content, now, now); err != nil {
			return nil, err
		}
	}
	seen := make(map[[2]int]bool)
	for _, edge := range collection.Edges {
		if edge.From == nil || edge.To == nil {
			return nil, ErrInvalidCollection
		}
		from, to := *edge.From, *edge.To
		if from < 0 || to < 0 || from >= len(ids) || to >= len(ids) || from == to {
			return nil, ErrInvalidCollection
		}
		// Like CreateCanvasEdge, collapse duplicates in either direction.
		pair := [2]int{min(from, to), max(from, to)}
		if seen[pair] {
			continue
		}
		seen[pair] = true
		if _, err := tx.ExecContext(ctx, `INSERT INTO canvas_edges (id, canvas_id, from_node, to_node, created_at)
			VALUES (?, ?, ?, ?, ?)`, uuid.NewString(), canvasID, ids[from], ids[to], now); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return GetCanvas(canvasID)
}
