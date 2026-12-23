package procurement

import (
	"bytes"
	"encoding/hex"
	"strings"
	"testing"
)

var fixtureInventorySecret = strings.Repeat("a1", 32)

func TestInventoryCredentialEncryptionIsBoundAndNonDeterministic(t *testing.T) {
	s := Service{CredentialSecret: fixtureInventorySecret}
	value := "user@example.invalid\npassword\twith-tab"
	first, err := s.encryptInventoryValue(value, "INV-ONE")
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.encryptInventoryValue(value, "INV-ONE")
	if err != nil || bytes.Equal(first, second) {
		t.Fatal("nonce was reused", err)
	}
	if bytes.Contains(first, []byte(value)) || bytes.Contains(first, []byte("password")) {
		t.Fatal("plaintext present in ciphertext")
	}
	plain, err := s.decryptInventoryValue(first, "INV-ONE")
	if err != nil || plain != value {
		t.Fatal("round trip changed credential", err)
	}
	if _, err = s.decryptInventoryValue(first, "INV-OTHER"); err == nil {
		t.Fatal("item substitution accepted")
	}
	if _, err = s.decryptInventoryValue(first[:5], "INV-ONE"); err == nil {
		t.Fatal("truncated ciphertext accepted")
	}
	wrong := Service{CredentialSecret: strings.Repeat("b2", 32)}
	if _, err = wrong.decryptInventoryValue(first, "INV-ONE"); err == nil {
		t.Fatal("wrong key accepted")
	}
}

func TestInventorySecretAndPayloadValidation(t *testing.T) {
	for _, secret := range []string{"", "not-hex", strings.Repeat("a1", 31)} {
		if (&Service{CredentialSecret: secret}).inventoryConfigured() {
			t.Fatal("invalid encryption key configured")
		}
	}
	for _, value := range []string{"a\r\nb\rc", "a\nb\tc"} {
		got, err := normalizeInventoryValue(value)
		if err != nil || strings.ContainsAny(got, "\r") {
			t.Fatal("newline normalization failed", err)
		}
	}
	for _, value := range []string{"", " \n\t", "a\x00b", "a\x7fb", strings.Repeat("x", 8193)} {
		if _, err := normalizeInventoryValue(value); err == nil {
			t.Fatal("unsafe payload accepted")
		}
	}
	if got, err := normalizeInventoryValue("  keep spaces\nlast  "); err != nil || got != "  keep spaces\nlast  " {
		t.Fatal("credential bytes were trimmed")
	}
	secret, _ := hex.DecodeString(fixtureInventorySecret)
	if len(secret) != 32 {
		t.Fatal("bad fixture")
	}
	if inventoryFingerprint("a\nb") != inventoryFingerprint("a\r\nb") || inventoryFingerprint("a\nb") == inventoryFingerprint("a\nc") {
		t.Fatal("fingerprint normalization mismatch")
	}
}

func TestInventoryKindNeverFallsBack(t *testing.T) {
	if got := resolveKind(supply{Supplier: "inventory"}, "", true, true, false, true); got != "inventory" {
		t.Fatal("inventory fell back", got)
	}
}
