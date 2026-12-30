package api

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/athenaeum-app/athena/server/internal/auth"
	"github.com/athenaeum-app/athena/server/internal/domain"
	"github.com/athenaeum-app/athena/server/internal/models"
	"github.com/athenaeum-app/athena/server/internal/permissions"
	"github.com/athenaeum-app/athena/server/internal/sync"
)

func (s *Server) handleConvertCanvasNode(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Kind        string `json:"kind"`
		Content     string `json:"content"`
		Destination string `json:"destination_id"`
		Title       string `json:"title"`
	}
	if decodeJSON(r, &request) != nil || request.Destination == "" || strings.TrimSpace(request.Content) == "" {
		writeError(w, http.StatusBadRequest, "missing destination or content")
		return
	}
	allowed := auth.PermissionsFromContext(r.Context())
	if !(request.Kind == models.CanvasNodeText && permissions.Has(allowed, permissions.CreateMoment) ||
		request.Kind == models.CanvasNodeSticky && permissions.Has(allowed, permissions.ManageTodos)) {
		writeError(w, http.StatusForbidden, "cannot convert this node")
		return
	}
	user := auth.UserFromContext(r.Context())
	id := r.PathValue("id")
	result, err := domain.ConvertCanvasNode(id, request.Kind, request.Content, request.Destination, user.ID, request.Title)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		writeError(w, http.StatusNotFound, "node or destination no longer exists")
		return
	case errors.Is(err, domain.ErrCanvasSourceChanged):
		writeError(w, http.StatusConflict, "node changed, reopen the Canvas")
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not convert node")
		return
	}
	if result.Moment != nil {
		sync.RecordEvent("MOMENT_CREATED", "MOMENT", result.Moment.ID, &user.ID, result.Moment)
		sync.RecordAudit(user.ID, "moment.create", "MOMENT", result.Moment.ID, nil)
	} else {
		sync.RecordEvent("TODO_ITEM_CREATED", "TODO_ITEM", result.Task.ID, &user.ID, result.Task)
	}
	sync.RecordEvent("CANVAS_NODE_UPDATED", "CANVAS_NODE", id, &user.ID, result.Node)
	writeJSON(w, http.StatusOK, result.Node)
}
