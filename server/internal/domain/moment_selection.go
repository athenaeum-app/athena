package domain

import "github.com/athenaeum-app/athena/server/internal/db"

type SelectedMoment struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	AuthorID *string `json:"author_id,omitempty"`
}

// SelectMoments freezes the targets of an action across all pages, without
// fetching bodies or including pinned Moments outside the current filters.
func SelectMoments(archiveID *string, search string, selectedTagIDs []string, filter *MomentFilter) ([]SelectedMoment, error) {
	moments := []SelectedMoment{}
	if search != "" && FTSQuery(search) == "" {
		return moments, nil
	}
	base, args := matchingMomentIDs(archiveID, search, selectedTagIDs, filter)
	rows, err := db.DB.Query(
		`SELECT id, title, author_id FROM moments WHERE id IN (`+base+`) ORDER BY timestamp DESC, id DESC`, args...,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var moment SelectedMoment
		if err := rows.Scan(&moment.ID, &moment.Title, &moment.AuthorID); err != nil {
			return nil, err
		}
		moments = append(moments, moment)
	}
	return moments, rows.Err()
}
