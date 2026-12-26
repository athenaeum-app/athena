package db

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"html"
	"net/url"
	"regexp"
	"strings"

	"modernc.org/sqlite"
)

// Match IDs independently of URL syntax, including absolute links, query
// strings, embeds and Markdown. Prefer retaining a bare ID to losing an asset.
var assetID = regexp.MustCompile(`(?i)[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}`)
var escape = regexp.MustCompile(`%[a-fA-F0-9]{2}`)

func AssetIDs(content string) []string {
	if len(content) < 36 {
		return nil
	}
	content = strings.ReplaceAll(content, `\-`, "-")
	content = html.UnescapeString(content)
	if strings.Contains(content, "%") {
		content = escape.ReplaceAllStringFunc(content, func(encoded string) string {
			decoded, _ := url.PathUnescape(encoded)
			return decoded
		})
	}
	return assetID.FindAllString(strings.ToLower(content), -1)
}

func init() {
	sqlite.MustRegisterDeterministicScalarFunction("asset_ids", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		content, ok := args[0].(string)
		if !ok {
			return nil, fmt.Errorf("expected text for asset reference check")
		}
		ids, err := json.Marshal(AssetIDs(content))
		return string(ids), err
	})
}

// Keep the scan and the write hooks in sync. Audit and sync events describe
// past edits, while saved versions and dismissed cards can still be opened.
var assetSources = map[string]string{
	"moments":                   "title content",
	"draft_assets":              "asset_id",
	"chat_messages":             "content display_name",
	"canvases":                  "title",
	"canvas_nodes":              "content style",
	"todo_lists":                "title notes",
	"todo_items":                "text",
	"projects":                  "title overview",
	"project_milestones":        "title",
	"project_cards":             "title body labels",
	"project_documents":         "title body",
	"project_document_versions": "title body",
	"project_document_comments": "anchor_text body",
	"archives":                  "name",
	"tags":                      "name",
	"settings":                  "value",
	"link_previews":             "image_url",
}

func assetText(columns, prefix string) string {
	var parts []string
	for _, column := range strings.Fields(columns) {
		parts = append(parts, "coalesce("+prefix+column+", '')")
	}
	return strings.Join(parts, " || ' ' || ")
}

func AssetContentSQL() string {
	var queries []string
	for table, columns := range assetSources {
		query := "SELECT " + assetText(columns, "") + " FROM " + table
		if table == "moments" || table == "chat_messages" {
			query += " WHERE deleted_at IS NULL"
		}
		queries = append(queries, query)
	}
	return strings.Join(queries, " UNION ALL ")
}

// An asset can be attached and detached between two daily scans. Cancel
// the old timer at write time even if the next scan never sees that link.
// TEMP matches the server's single SQLite connection and keeps the hooks
// out of database backups.
func installAssetHooks() error {
	for table, columns := range assetSources {
		content := assetText(columns, "NEW.")
		for _, event := range []string{"INSERT", "UPDATE"} {
			statement := fmt.Sprintf(`CREATE TEMP TRIGGER IF NOT EXISTS asset_%s_%s AFTER %s ON main.%s
				BEGIN
					UPDATE assets SET unused_since=NULL WHERE unused_since IS NOT NULL
					AND id IN (SELECT value FROM json_each(asset_ids(%s)));
				END`, table, event, event, table, content)
			if _, err := DB.Exec(statement); err != nil {
				return err
			}
		}
	}
	return nil
}
