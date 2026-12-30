package api

import (
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/athenaeum-app/athena/server/internal/auth"
	"github.com/athenaeum-app/athena/server/internal/domain"
	"github.com/athenaeum-app/athena/server/internal/permissions"
	"github.com/athenaeum-app/athena/server/internal/sync"
)

// Recovery only accepts a locator. Neither the preview nor the client supplies
// trusted content for the actual write.
type canvasSource struct {
	ID      string `json:"id"`
	AuditID int64  `json:"audit_id,omitempty"`
	Backup  string `json:"backup,omitempty"`
}

func (s *Server) handleCanvasRecovery(w http.ResponseWriter, r *http.Request) {
	if !permissions.Has(auth.PermissionsFromContext(r.Context()), permissions.ManageCanvas) {
		writeError(w, http.StatusForbidden, "insufficient permissions")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	list := r.Method == http.MethodGet && r.PathValue("id") == ""
	var source canvasSource
	if r.Method == http.MethodPost {
		if err := decodeJSON(r, &source); err != nil {
			writeError(w, http.StatusBadRequest, "invalid recovery request")
			return
		}
	} else {
		query := r.URL.Query()
		source.ID, source.Backup = r.PathValue("id"), query.Get("backup")
		if query.Has("audit_id") {
			id, err := strconv.ParseInt(query.Get("audit_id"), 10, 64)
			if err != nil || id <= 0 || list {
				writeError(w, http.StatusBadRequest, "invalid audit entry")
				return
			}
			source.AuditID = id
		}
	}
	if !list && (source.ID == "" || source.AuditID < 0 || (source.AuditID > 0) == (source.Backup != "")) {
		writeError(w, http.StatusBadRequest, "choose a canvas and one recovery source")
		return
	}
	var backup *sql.DB
	var err error
	if source.Backup != "" {
		backup, err = openCanvasBackup(s.cfg.DBPath, source.Backup)
		if err != nil {
			writeError(w, http.StatusNotFound, "backup unavailable")
			return
		}
		defer backup.Close()
	}
	if list {
		var snapshots []domain.CanvasSnapshot
		if backup == nil {
			snapshots, err = domain.DeletedCanvases(r.Context())
		} else {
			snapshots, err = domain.MissingCanvases(r.Context(), backup)
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not list recoverable canvases")
			return
		}
		writeJSON(w, http.StatusOK, snapshots)
		return
	}
	canvas, err := domain.ReadCanvasSnapshot(r.Context(), source.ID, source.AuditID, backup)
	if err != nil {
		if errors.Is(err, domain.ErrCanvasSnapshot) {
			writeError(w, http.StatusUnprocessableEntity, err.Error())
		} else {
			writeError(w, http.StatusInternalServerError, "could not read canvas snapshot")
		}
		return
	}
	if canvas == nil {
		writeError(w, http.StatusNotFound, "canvas snapshot not found")
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, canvas)
		return
	}
	if err := domain.RecoverCanvas(r.Context(), canvas); err != nil {
		if errors.Is(err, domain.ErrCanvasConflict) {
			writeError(w, http.StatusConflict, err.Error())
		} else {
			writeError(w, http.StatusInternalServerError, "could not recover canvas")
		}
		return
	}
	user := auth.UserFromContext(r.Context())
	sync.RecordAudit(user.ID, "canvas.recover", "CANVAS", canvas.ID, source)
	sync.RecordEvent("CANVAS_CREATED", "CANVAS", canvas.ID, &user.ID, canvas)
	writeJSON(w, http.StatusCreated, canvas)
}

// VACUUM INTO snapshots are standalone. Immutable mode avoids writing SQLite
// sidecars and bypasses the live database's startup migrations and hooks.
func openCanvasBackup(dbPath, name string) (*sql.DB, error) {
	path, err := sync.BackupFilePath(dbPath, name)
	if err != nil || !strings.HasSuffix(name, ".db") || !filepath.IsLocal(name) {
		return nil, os.ErrInvalid
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, os.ErrNotExist
	}
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	absolute = filepath.ToSlash(absolute)
	if !strings.HasPrefix(absolute, "/") {
		absolute = "/" + absolute
	}
	uri := url.URL{Scheme: "file", Path: absolute, RawQuery: "mode=ro&immutable=1"}
	return sql.Open("sqlite", uri.String())
}
