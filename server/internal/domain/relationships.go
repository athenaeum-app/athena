package domain

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/athenaeum-app/athena/server/internal/db"
)

type RelatedEntity struct {
	Kind      string `json:"kind"`
	ID        string `json:"id"`
	Title     string `json:"title"`
	ProjectID string `json:"project_id,omitempty"`
	ListID    string `json:"list_id,omitempty"`
	NodeID    string `json:"node_id,omitempty"`
}

type Relationships struct {
	Incoming []RelatedEntity `json:"incoming"`
	Outgoing []RelatedEntity `json:"outgoing"`
}

type referenceKey struct{ kind, id string }

func IsRelationshipKind(kind string) bool {
	switch kind {
	case "moment", "chat", "project", "doc", "card", "todo", "task", "canvas", "agenda":
		return true
	}
	return false
}

// Restrict the two large tables before the UNION. SQLite otherwise scans
// both tables even when resolving just one ID. The requested row and replies
// need their own lookups because they need not contain an Embed token.
const referenceCandidates = `
WITH candidate_moments AS (
    SELECT rowid FROM moments WHERE id=?4
    UNION ALL
    SELECT rowid FROM moments INDEXED BY idx_moments_embed_sources
    WHERE deleted_at IS NULL AND (instr(content, '[[')>0 OR instr(content, '::')>0)
      AND instr(content, ?5)>0
), candidate_messages AS (
    SELECT rowid FROM chat_messages WHERE id=?4
    UNION ALL
    SELECT rowid FROM chat_messages WHERE ?3='chat' AND reply_to_id=?4
    UNION ALL
    SELECT rowid FROM chat_messages INDEXED BY idx_chat_embed_sources
    WHERE deleted_at IS NULL AND (instr(content, '[[')>0 OR instr(content, '::')>0)
      AND instr(content, ?5)>0
),`

const referenceTargets = `
WITH candidate_moments AS (
    SELECT rowid FROM moments WHERE id IN (SELECT value FROM json_each(?3))
), candidate_messages AS (
    SELECT rowid FROM chat_messages WHERE id IN (SELECT value FROM json_each(?3))
),`

// Use current bodies, never version snapshots or deleted content. A Canvas
// can supply several entry points to the same target. Its node ID matters
// going back to the source, not when opening a Canvas embedded elsewhere.
const referenceSources = `
sources(kind, id, title, project_id, list_id, node_id, body, direct_kind, direct_id) AS (
    SELECT 'moment', id, title, '', '', '', content, '', ''
      FROM moments WHERE ?1 AND deleted_at IS NULL AND rowid IN candidate_moments
    UNION ALL
    SELECT 'chat', id, substr(content, 1, 100), '', '', '', content, 'chat', coalesce(reply_to_id, '')
      FROM chat_messages WHERE ?2 AND deleted_at IS NULL AND rowid IN candidate_messages
    UNION ALL
    SELECT 'project', id, title, '', '', '', overview, '', '' FROM projects
    UNION ALL
    SELECT 'doc', id, title, project_id, '', '', body, '', '' FROM project_documents WHERE kind='document'
    UNION ALL
    SELECT 'card', id, title, project_id, '', '', body, '', '' FROM project_cards
    UNION ALL
    SELECT 'todo', id, title, '', '', '', '', '', '' FROM todo_lists
    UNION ALL
    SELECT 'task', id, text, '', list_id, '', '', 'moment', coalesce(moment_id, '') FROM todo_items
    UNION ALL
    SELECT 'canvas', canvas.id, canvas.title, '', '', coalesce(node.id, ''),
           CASE WHEN node.kind='text' THEN node.content ELSE '' END,
           CASE WHEN node.kind LIKE '%-ref' THEN substr(node.kind, 1, length(node.kind)-4) ELSE '' END,
           coalesce(node.content, '')
      FROM canvases canvas LEFT JOIN canvas_nodes node ON node.canvas_id=canvas.id
    UNION ALL
    VALUES ('agenda','all','Agenda','','','','','',''),
           ('agenda','tasks','Agenda (tasks)','','','','','',''),
           ('agenda','projects','Agenda (projects)','','','','','','')
)
`

// RelationshipsFor follows a single hop. Expanding a graph in the client
// doesn't require sending the entire library or recursively traversing cycles.
func RelationshipsFor(ctx context.Context, kind, id string, showMoments, showChat bool) (*Relationships, error) {
	root := referenceKey{kind, id}
	needle := id
	if kind == "agenda" {
		needle = "::agenda"
	}
	// Only parse bodies that can contain the requested target. Exact token
	// matching below discards prose, code examples and unrelated ID substrings.
	rows, err := db.DB.QueryContext(ctx, referenceCandidates+referenceSources+`
		SELECT * FROM sources
		WHERE (kind=?3 AND id=?4) OR instr(body, ?5)>0
		   OR (direct_kind=?3 AND direct_id=?4)
		   OR (?3='project' AND project_id=?4) OR (?3='todo' AND list_id=?4)
		ORDER BY kind, title, id, node_id`, showMoments, showChat, kind, id, needle)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := &Relationships{Incoming: []RelatedEntity{}, Outgoing: []RelatedEntity{}}
	targets := make(map[referenceKey]bool)
	found := false
	for rows.Next() {
		var source RelatedEntity
		var body string
		var direct referenceKey
		if err := rows.Scan(&source.Kind, &source.ID, &source.Title, &source.ProjectID, &source.ListID,
			&source.NodeID, &body, &direct.kind, &direct.id); err != nil {
			return nil, err
		}
		key := referenceKey{source.Kind, source.ID}
		if (kind == "project" && source.ProjectID == id) || (kind == "todo" && source.ListID == id) {
			targets[key] = true
		}
		references := bodyReferences(body)
		if direct.id != "" && direct.kind != "" {
			references[direct] = true
		}
		if root == key {
			found = true
			for target := range references {
				targets[target] = true
			}
		} else if references[root] {
			result.Incoming = append(result.Incoming, source)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if !found {
		return nil, nil
	}
	delete(targets, root)
	if len(targets) == 0 {
		return result, nil
	}
	// Resolve in one batch through the same visibility rules. A stale token
	// cannot make a deleted or forbidden target show up in outgoing results.
	ids := make([]string, 0, len(targets))
	for target := range targets {
		ids = append(ids, target.id)
	}
	encodedIDs, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	resolved, err := db.DB.QueryContext(ctx, referenceTargets+referenceSources+`
		SELECT DISTINCT kind, id, title, project_id, list_id FROM sources
		WHERE id IN (SELECT value FROM json_each(?3))
		ORDER BY kind, title, id`, showMoments, showChat, string(encodedIDs))
	if err != nil {
		return nil, err
	}
	defer resolved.Close()
	for resolved.Next() {
		var entity RelatedEntity
		if err := resolved.Scan(&entity.Kind, &entity.ID, &entity.Title, &entity.ProjectID, &entity.ListID); err != nil {
			return nil, err
		}
		if targets[referenceKey{entity.Kind, entity.ID}] {
			result.Outgoing = append(result.Outgoing, entity)
		}
	}
	return result, resolved.Err()
}

// Match MomentBody's token grammar, including legacy IDs and scoped Agenda
// views. Code samples render literally, so they must not create backlinks.
var embedToken = regexp.MustCompile(`::(todo|canvas|project|doc|task|card):([A-Za-z0-9_-]{6,})::|::agenda(?::(all|tasks|projects))?::|\[\[([A-Za-z0-9_-]{6,})\]\]`)
var openingFence = regexp.MustCompile("^[ \\t]{0,3}(`{3,}|~{3,})")
var inlineTicks = regexp.MustCompile("`+")

func bodyReferences(body string) map[referenceKey]bool {
	references := make(map[referenceKey]bool)
	if !strings.Contains(body, "::") && !strings.Contains(body, "[[") {
		return references
	}
	collect := func(text string) {
		for _, token := range embedToken.FindAllStringSubmatch(text, -1) {
			switch {
			case token[4] != "":
				references[referenceKey{"moment", token[4]}] = true
			case token[1] != "":
				references[referenceKey{token[1], token[2]}] = true
			case token[3] != "":
				references[referenceKey{"agenda", token[3]}] = true
			default:
				references[referenceKey{"agenda", "all"}] = true
			}
		}
	}
	collectProse := func(text string) {
		ticks := inlineTicks.FindAllStringIndex(text, -1)
		next := make(map[int]int)
		closing := make([]int, len(ticks))
		for i := len(ticks) - 1; i >= 0; i-- {
			length := ticks[i][1] - ticks[i][0]
			closing[i] = next[length]
			next[length] = i
		}
		start := 0
		for i := 0; i < len(ticks); i++ {
			if closing[i] != 0 {
				collect(text[start:ticks[i][0]])
				i = closing[i]
				start = ticks[i][1]
			}
		}
		collect(text[start:])
	}
	var fence string
	start, offset := 0, 0
	for line := range strings.SplitAfterSeq(body, "\n") {
		if match := openingFence.FindStringSubmatch(line); match != nil {
			if fence == "" {
				collectProse(body[start:offset])
				fence = match[1]
			} else if strings.HasPrefix(match[1], fence) && strings.TrimSpace(line[len(match[0]):]) == "" {
				fence = ""
				start = offset + len(line)
			}
		}
		offset += len(line)
	}
	if fence == "" {
		collectProse(body[start:])
	}
	return references
}
