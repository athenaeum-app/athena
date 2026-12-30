package api

import (
	"errors"
	"net/http"

	"github.com/athenaeum-app/athena/server/internal/auth"
	"github.com/athenaeum-app/athena/server/internal/domain"
	"github.com/athenaeum-app/athena/server/internal/permissions"
	"github.com/athenaeum-app/athena/server/internal/sync"
)

type momentTagsRequest struct {
	MomentIDs []string                 `json:"moment_ids"`
	TagIDs    []string                 `json:"tag_ids"`
	Remove    bool                     `json:"remove"`
	Undo      []domain.MomentTagChange `json:"undo"`
}

func (s *Server) handleMomentTags(w http.ResponseWriter, r *http.Request) {
	const maxChanges = 20000
	var req momentTagsRequest
	r.Body = http.MaxBytesReader(w, r.Body, 4<<20)
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid tag request")
		return
	}
	var changes []domain.MomentTagChange
	if req.Undo != nil {
		if len(req.Undo) == 0 || len(req.Undo) > maxChanges || req.MomentIDs != nil || req.TagIDs != nil || req.Remove {
			writeError(w, http.StatusBadRequest, "invalid tag undo")
			return
		}
		changes = req.Undo
		for i := range changes {
			changes[i].Added = !changes[i].Added
		}
	} else {
		if len(req.MomentIDs) == 0 || len(req.TagIDs) == 0 || len(req.MomentIDs) > maxChanges/len(req.TagIDs) {
			writeError(w, http.StatusBadRequest, "select between 1 and 20000 moment and tag pairs")
			return
		}
		for _, momentID := range req.MomentIDs {
			for _, tagID := range req.TagIDs {
				changes = append(changes, domain.MomentTagChange{MomentID: momentID, TagID: tagID, Added: !req.Remove})
			}
		}
	}
	user := auth.UserFromContext(r.Context())
	perms := auth.PermissionsFromContext(r.Context())
	canEditAny := permissions.Has(perms, permissions.EditAnyMoment)
	canEditOwn := permissions.Has(perms, permissions.EditOwnMoment)
	applied, err := domain.ApplyMomentTags(changes, func(authorID string) bool {
		return canEditAny || (canEditOwn && authorID == user.ID)
	})
	switch {
	case errors.Is(err, domain.ErrMomentTagDenied):
		writeError(w, http.StatusForbidden, err.Error())
		return
	case errors.Is(err, domain.ErrMomentTagMissing):
		writeError(w, http.StatusNotFound, err.Error())
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "failed to update tags")
		return
	}
	if len(applied) != 0 {
		// Send one invalidation for the batch. Duplicating every Moment body
		// in the event log would swamp a poll for a large selection.
		sync.RecordEvent("MOMENT_TAGS_CHANGED", "MOMENT", applied[0].MomentID, &user.ID, nil)
		sync.RecordAudit(user.ID, "moment.tags", "MOMENT", applied[0].MomentID, applied)
	}
	writeJSON(w, http.StatusOK, map[string]any{"changes": applied})
}
