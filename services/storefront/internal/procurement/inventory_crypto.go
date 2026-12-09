package procurement

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"unicode/utf8"

	"gptibo/storefront/internal/fault"
	"gptibo/storefront/internal/security"
)

const (
	maxInventoryValues = 50
	maxInventoryBytes  = 8192
)

// Inventory payloads are the only delivery values allowed to contain tabs and
// newlines. No trimming: whitespace can be meaningful in multiline credentials.
func normalizeInventoryValue(value string) (string, error) {
	value = strings.ReplaceAll(strings.ReplaceAll(value, "\r\n", "\n"), "\r", "\n")
	if strings.TrimSpace(value) == "" || !utf8.ValidString(value) || len(value) > maxInventoryBytes {
		return "", errors.New("invalid inventory credential size or encoding")
	}
	for _, r := range value {
		if (r < 32 && r != '\n' && r != '\t') || r == 127 {
			return "", errors.New("inventory credential contains a control character")
		}
	}
	return value, nil
}

func inventoryFingerprint(value string) string {
	value, _ = normalizeInventoryValue(value)
	sum := sha256.Sum256([]byte("storefront:inventory-credential:v1\x00" + value))
	return hex.EncodeToString(sum[:])
}

// A separate HMAC-derived key and authenticated item id prevent ciphertext
// substitution between items. nonce || ciphertext (including GCM tag) is stored.
func (s *Service) inventoryCipher() (cipher.AEAD, error) {
	secret, err := hex.DecodeString(s.CredentialSecret)
	if err != nil || len(secret) != 32 {
		return nil, fault.New(503, "库存资料加密服务未配置。")
	}
	h := hmac.New(sha256.New, secret)
	h.Write([]byte("storefront:inventory-credentials:v1"))
	block, err := aes.NewCipher(h.Sum(nil))
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (s *Service) encryptInventoryValue(value, id string) ([]byte, error) {
	aead, err := s.inventoryCipher()
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return nil, err
	}
	return aead.Seal(nonce, nonce, []byte(value), []byte("inventory-item:"+id)), nil
}

func (s *Service) decryptInventoryValue(encrypted []byte, id string) (string, error) {
	aead, err := s.inventoryCipher()
	if err != nil {
		return "", err
	}
	if len(encrypted) < aead.NonceSize()+aead.Overhead() {
		return "", errors.New("invalid encrypted inventory credential")
	}
	plain, err := aead.Open(nil, encrypted[:aead.NonceSize()], encrypted[aead.NonceSize():], []byte("inventory-item:"+id))
	if err != nil {
		return "", errors.New("inventory credential decryption failed")
	}
	return normalizeInventoryValue(string(plain))
}

func (s *Service) inventoryID() string { return "INV-" + strings.ToUpper(security.ID()) }
