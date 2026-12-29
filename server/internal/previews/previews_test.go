package previews

import (
	"net/url"
	"testing"
)

func TestPostDestination(t *testing.T) {
	original, _ := url.Parse("https://vm.tiktok.com/ABC")
	for address, want := range map[string]string{
		"https://www.tiktok.com/@example/video/123?share=tracking#fragment": "https://tiktok.com/@example/video/123",
		"https://tiktok.com.example.org/@example/video/123":                 "",
		"https://www.reddit.com/r/books/comments/abc":                       "",
	} {
		final, _ := url.Parse(address)
		if got := postDestination(original, final); got != want {
			t.Errorf("postDestination(%s) = %q, want %q", address, got, want)
		}
	}
}
