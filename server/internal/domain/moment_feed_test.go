package domain

import (
	"testing"
	"time"

	"github.com/athenaeum-app/athena/server/internal/db"
)

func TestFeedCursorAcrossEqualTimestamps(t *testing.T) {
	setupDB(t)
	archive, err := CreateArchive("Notebook")
	if err != nil {
		t.Fatal(err)
	}
	timestamp := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, id := range []string{"first", "second", "third"} {
		if _, err := db.DB.Exec(`INSERT INTO moments (id, archive_id, timestamp) VALUES (?, ?, ?)`, id, archive.ID, timestamp); err != nil {
			t.Fatal(err)
		}
	}
	for _, archiveID := range []*string{nil, &archive.ID} {
		var cursor *MomentCursor
		for _, expected := range []string{"third", "second", "first"} {
			page, err := ListMoments(archiveID, cursor, 1, nil)
			if err != nil || len(page) != 1 || page[0].ID != expected {
				t.Fatalf("expected %q, got %+v, err %v", expected, page, err)
			}
			cursor = &MomentCursor{Timestamp: page[0].Timestamp, ID: page[0].ID}
		}
	}
}

func BenchmarkMomentFeed(b *testing.B) {
	if err := db.Open(b.TempDir() + "/feed.db"); err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { db.Close() })
	archive, err := CreateArchive("Notebook")
	if err != nil {
		b.Fatal(err)
	}
	timestamp := time.Now().UTC()
	if _, err := db.DB.Exec(`
		WITH RECURSIVE sequence(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM sequence WHERE i<30000)
		INSERT INTO moments (id, archive_id, content, timestamp)
		SELECT printf('moment_%06d',i), ?, printf('%0760d', i), ? FROM sequence`, archive.ID, timestamp); err != nil {
		b.Fatal(err)
	}
	for name, cursor := range map[string]*MomentCursor{
		"first": nil,
		"deep":  {Timestamp: timestamp, ID: "moment_001000"},
	} {
		b.Run(name, func(b *testing.B) {
			for b.Loop() {
				page, err := ListMoments(nil, cursor, 50, nil)
				if err != nil || len(page) != 50 {
					b.Fatalf("page size %d, err %v", len(page), err)
				}
			}
		})
	}
}
