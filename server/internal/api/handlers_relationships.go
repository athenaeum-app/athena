package api

import (
	"net/http"

	"github.com/athenaeum-app/athena/server/internal/auth"
	"github.com/athenaeum-app/athena/server/internal/domain"
	"github.com/athenaeum-app/athena/server/internal/permissions"
)

func (s *Server) handleRelationships(w http.ResponseWriter, r *http.Request) {
	kind, id := r.URL.Query().Get("kind"), r.URL.Query().Get("id")
	perms := auth.PermissionsFromContext(r.Context())
	showMoments := permissions.Has(perms, permissions.ViewMoments)
	showChat := permissions.Has(perms, permissions.ViewChat)
	if (kind == "moment" && !showMoments) || (kind == "chat" && !showChat) {
		writeError(w, http.StatusForbidden, "permission denied")
		return
	}
	if id == "" || !domain.IsRelationshipKind(kind) {
		writeError(w, http.StatusBadRequest, "expected a kind and id")
		return
	}
	result, err := domain.RelationshipsFor(r.Context(), kind, id, showMoments, showChat)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load relationships")
		return
	}
	if result == nil {
		writeError(w, http.StatusNotFound, "item not found")
		return
	}
	writeJSON(w, http.StatusOK, result)
}
