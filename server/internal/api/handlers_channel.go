package api

import (
	"encoding/json"
	"errors"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/athenaeum-app/athena/server/internal/auth"
	"github.com/athenaeum-app/athena/server/internal/permissions"
	serverSync "github.com/athenaeum-app/athena/server/internal/sync"
)

type channelStatus struct {
	Channel               string `json:"channel"`
	Version               string `json:"version,omitempty"`
	StableVersion         string `json:"stableVersion,omitempty"`
	RecoveryAt            string `json:"recoveryAt,omitempty"`
	CanRollback           bool   `json:"canRollback,omitempty"`
	ExperimentalAvailable *bool  `json:"experimentalAvailable,omitempty"`
	Busy                  bool   `json:"busy,omitempty"`
	Paused                bool   `json:"paused,omitempty"`
	Error                 string `json:"error,omitempty"`
}

type channelRequest struct {
	Action     string `json:"action"`
	RecoveryAt string `json:"recoveryAt,omitempty"`
}

// The host owns the deployment and recovery points. Keep the control directory
// separate from library data so restoring a backup cannot replay a request.
func readChannelStatus(dir string) (channelStatus, bool) {
	fallback := channelStatus{Channel: "stable"}
	if os.Getenv("ATHENA_RELEASE_CHANNEL") == "experimental" {
		fallback.Channel = "experimental"
	}
	if dir == "" {
		return fallback, false
	}
	file, err := os.Open(filepath.Join(dir, "status.json"))
	if err != nil {
		return fallback, false
	}
	defer file.Close()
	var status channelStatus
	if json.NewDecoder(file).Decode(&status) != nil || (status.Channel != "stable" && status.Channel != "experimental") {
		return fallback, false
	}
	// While Compose checks the new server, the host still reports the
	// previously healthy build. Label clients with the image serving them.
	if status.Busy && os.Getenv("ATHENA_RELEASE_CHANNEL") != "" && status.Channel != fallback.Channel {
		status.Channel = fallback.Channel
		status.Version = ""
	}
	info, err := file.Stat()
	if err != nil || time.Since(info.ModTime()) > 2*time.Minute {
		return channelStatus{Channel: status.Channel}, false
	}
	if _, err := os.Stat(filepath.Join(dir, "request.json")); err == nil {
		status.Busy = true
	} else if !errors.Is(err, os.ErrNotExist) {
		return channelStatus{Channel: status.Channel}, false
	}
	return status, true
}

// The single server is the only command producer. Serialize the status
// check through publication so competing admins cannot replace each other's
// commands. The host consumes only the complete, renamed file.
var channelChange sync.Mutex

func queueChannelRequest(dir string, request channelRequest) error {
	file, err := os.CreateTemp(dir, ".channel-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	// The host helper can run as a different user from the container.
	// The enclosing control directory is private to the deployment.
	if err := file.Chmod(0644); err != nil {
		file.Close()
		return err
	}
	err = json.NewEncoder(file).Encode(request)
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(file.Name(), filepath.Join(dir, "request.json"))
}

func (s *Server) handleReleaseChannel(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	dir := os.Getenv("ATHENA_CHANNEL_DIR")
	perms := auth.PermissionsFromContext(r.Context())
	canManage := permissions.Has(perms, permissions.ManageServer) && permissions.Has(perms, permissions.ManageBackups)
	if r.Method == http.MethodGet {
		status, online := readChannelStatus(dir)
		if !canManage {
			writeJSON(w, http.StatusOK, channelStatus{Channel: status.Channel})
			return
		}
		writeJSON(w, http.StatusOK, struct {
			channelStatus
			Configured bool `json:"configured"`
			Online     bool `json:"online"`
		}{status, dir != "", online})
		return
	}
	if !canManage {
		writeError(w, http.StatusForbidden, "requires server and backup management permissions")
		return
	}
	var request channelRequest
	contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	if contentType != "application/json" || decodeJSON(r, &request) != nil {
		writeError(w, http.StatusBadRequest, "invalid channel request")
		return
	}
	channelChange.Lock()
	defer channelChange.Unlock()
	status, online := readChannelStatus(dir)
	if !online {
		writeError(w, http.StatusServiceUnavailable, "release manager unavailable")
		return
	}
	if status.Busy {
		writeError(w, http.StatusConflict, "a channel change is already pending")
		return
	}
	switch request.Action {
	case "experimental", "stable":
		if request.Action == "experimental" && status.Channel == "stable" &&
			(status.ExperimentalAvailable == nil || !*status.ExperimentalAvailable) {
			writeError(w, http.StatusConflict, "no new Experimental build available")
			return
		}
		if request.Action == status.Channel && !status.Paused {
			writeError(w, http.StatusConflict, "channel already active")
			return
		}
	case "rollback":
		if !status.CanRollback {
			writeError(w, http.StatusConflict, "software rollback unavailable")
			return
		}
	case "recover":
		// Bind confirmation to the precise point shown in the dialog.
		if _, err := time.Parse(time.RFC3339, status.RecoveryAt); err != nil || request.RecoveryAt != status.RecoveryAt {
			writeError(w, http.StatusConflict, "recovery point unavailable or changed")
			return
		}
	default:
		writeError(w, http.StatusBadRequest, "unknown channel action")
		return
	}
	if request.Action != "recover" {
		request.RecoveryAt = ""
	}
	if err := queueChannelRequest(dir, request); err != nil {
		log.Printf("queue release channel request: %v", err)
		writeError(w, http.StatusServiceUnavailable, "cannot queue channel change")
		return
	}
	user := auth.UserFromContext(r.Context())
	serverSync.RecordAudit(user.ID, "channel.request", "SERVER", status.Channel, request)
	writeJSON(w, http.StatusAccepted, map[string]bool{"queued": true})
}
