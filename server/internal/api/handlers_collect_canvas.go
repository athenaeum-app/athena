package api

import (
	"errors"
	"net/http"

	"github.com/athenaeum-app/athena/server/internal/auth"
	"github.com/athenaeum-app/athena/server/internal/domain"
	"github.com/athenaeum-app/athena/server/internal/sync"
)

func (s *Server) handleCollectCanvas(w http.ResponseWriter, r *http.Request) {
	var collection domain.CanvasCollection
	if err := decodeJSON(r, &collection); err != nil {
		writeError(w, http.StatusBadRequest, "invalid collection")
		return
	}
	user := auth.UserFromContext(r.Context())
	canvas, err := domain.CollectCanvas(r.Context(), collection, user.ID)
	switch {
	case errors.Is(err, domain.ErrInvalidCollection):
		writeError(w, http.StatusBadRequest, err.Error())
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not save collection")
		return
	case canvas == nil:
		writeError(w, http.StatusNotFound, "canvas not found")
		return
	}
	event, status := "CANVAS_UPDATED", http.StatusOK
	if collection.CanvasID == "" {
		event, status = "CANVAS_CREATED", http.StatusCreated
	}
	sync.RecordEvent(event, "CANVAS", canvas.ID, &user.ID, canvas)
	sync.RecordAudit(user.ID, "canvas.collect", "CANVAS", canvas.ID, map[string]int{"nodes": len(collection.Nodes), "edges": len(collection.Edges)})
	writeJSON(w, status, canvas)
}
