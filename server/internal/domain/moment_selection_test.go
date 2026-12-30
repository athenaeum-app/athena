package domain

import "testing"

func TestSelectMomentsRespectsArchiveSearchAndTags(t *testing.T) {
	setupDB(t)
	ids := facetFixture(t)
	selection, err := SelectMoments(&ids.journal, "bod", []string{ids.games, ids.dev}, nil)
	if err != nil || len(selection) != 1 || selection[0].Title != "g3" {
		t.Fatalf("expected only g3, got %v (%v)", selection, err)
	}
	selection, err = SelectMoments(&ids.ideas, "bod", []string{ids.games}, nil)
	if err != nil || len(selection) != 0 {
		t.Fatalf("selected Moments from the wrong Archive: %v (%v)", selection, err)
	}
	selection, err = SelectMoments(nil, "g1", nil, nil)
	if err != nil || len(selection) != 1 || selection[0].Title != "g1" {
		t.Fatalf("search returned %v (%v)", selection, err)
	}
}

func TestSelectMomentsIncludesUnloadedResults(t *testing.T) {
	setupDB(t)
	archive, err := CreateArchive("Read later")
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 101; i++ {
		if _, err := CreateMoment(archive.ID, "", "Matching", "Body", nil); err != nil {
			t.Fatal(err)
		}
	}
	selection, err := SelectMoments(nil, "matching", nil, nil)
	if err != nil || len(selection) != 101 {
		t.Fatalf("selected %d of 101 Moments (%v)", len(selection), err)
	}
}
