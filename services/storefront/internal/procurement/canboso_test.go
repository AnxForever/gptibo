package procurement

import (
	"context"
	"encoding/json"
	"errors"
	"gptibo/storefront/internal/security"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testCanbosoKey = "tgb_0123456789abcdef0123456789abcdef01234567"

func canbosoFixture(t *testing.T, h http.HandlerFunc) *CanbosoSupplier {
	t.Helper()
	ts := httptest.NewTLSServer(h)
	t.Cleanup(ts.Close)
	return &CanbosoSupplier{Base: ts.URL, Key: testCanbosoKey, HTTP: ts.Client()}
}

func TestCanbosoPurchaseCarriesCredentials(t *testing.T) {
	var seenID, seenKey, seenMethod, seenPath string
	var body map[string]any
	c := canbosoFixture(t, func(w http.ResponseWriter, r *http.Request) {
		seenID, seenKey, seenMethod, seenPath = r.Header.Get("Idempotency-Key"), r.Header.Get("x-buyer-key"), r.Method, r.URL.Path
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		_, _ = w.Write([]byte(`{"success":true,"order":{"orderCode":"ORDER1A2B","status":"completed","productId":"p1","quantity":1,"delivery":{"accounts":[{"user":"buyer@example.com","password":"pw123","verifyEmail":"rec@example.com","expiryText":"2026-11-22"}]},"payment":{"amount":9.87,"currency":"USD"}}}`))
	})
	order, e := c.Purchase(context.Background(), "p1", "cbx_ORDERID01")
	if e != nil {
		t.Fatal(e)
	}
	if seenMethod != http.MethodPost || seenPath != "/api/v2/telegram-buyer/purchase" {
		t.Fatal("wrong endpoint", seenMethod, seenPath)
	}
	if seenKey != testCanbosoKey || seenID != "cbx_ORDERID01" {
		t.Fatal("missing buyer or idempotency header", seenKey, seenID)
	}
	if body["product_id"] != "p1" || body["quantity"] != float64(1) {
		t.Fatal("wrong purchase body", body)
	}
	if order.Code != "ORDER1A2B" || order.Status != "completed" || order.Payment.Amount != 9.87 {
		t.Fatal("order not parsed", order)
	}
	if len(order.Delivery.Accounts) != 1 {
		t.Fatal("delivery lost", order.Delivery)
	}
	value, e := canbosoValue(order.Delivery.Accounts[0])
	if e != nil {
		t.Fatal(e)
	}
	if strings.ContainsAny(value, "\r\n\t") || !strings.Contains(value, "buyer@example.com") || !strings.Contains(value, "pw123") {
		t.Fatal("unexpected delivery value", value)
	}
}

func TestCanbosoBalanceErrorIsRecognised(t *testing.T) {
	c := canbosoFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"success":false,"message":"钱包余额不足","payment":{"currency":"USD","balance":0}}`))
	})
	if _, e := c.Purchase(context.Background(), "p1", "cbx_ORDERID01"); !errors.Is(e, ErrCanbosoBalance) {
		t.Fatal("balance error not classified", e)
	}
}

func TestCanbosoRejectsMalformedConfiguration(t *testing.T) {
	for _, c := range [][2]string{
		{"", testCanbosoKey},
		{"http://canboso.example.invalid", testCanbosoKey},
		{"https://canboso.example.invalid/api", testCanbosoKey},
		{"https://canboso.example.invalid", "abc"},
		{"https://user:pw@canboso.example.invalid", testCanbosoKey},
	} {
		if _, e := NewCanbosoSupplier(c[0], c[1]); e == nil {
			t.Fatal("accepted", c[0])
		}
	}
	if _, e := NewCanbosoSupplier("https://canboso.example.invalid", testCanbosoKey); e != nil {
		t.Fatal(e)
	}
}

func TestValidateCanboso(t *testing.T) {
	product := func(id, currency string, price float64, available float64) CanbosoProduct {
		var p CanbosoProduct
		p.ID, p.Price.Currency, p.Price.Amount = id, currency, price
		p.Availability.Available = &available
		return p
	}
	if e := validateCanboso([]CanbosoProduct{product("p1", "USD", 9.87, 3)}, "p1", 987); e != nil {
		t.Fatal(e)
	}
	if e := validateCanboso([]CanbosoProduct{product("p1", "USD", 9.87, 0)}, "p1", 987); !errors.Is(e, ErrOutOfStock) {
		t.Fatal("sold-out product accepted", e)
	}
	if e := validateCanboso([]CanbosoProduct{product("p1", "USD", 9.88, 3)}, "p1", 987); e == nil {
		t.Fatal("price above ceiling accepted")
	}
	if e := validateCanboso([]CanbosoProduct{product("p1", "VND", 9.87, 3)}, "p1", 987); e == nil {
		t.Fatal("foreign currency accepted")
	}
}

func TestCanbosoValueRejectsInjectedCredentials(t *testing.T) {
	if _, e := canbosoValue(CanbosoAccount{User: "a@b.c", Password: "x\ny"}); e == nil {
		t.Fatal("newline accepted")
	}
	if _, e := canbosoValue(CanbosoAccount{User: "  "}); e == nil {
		t.Fatal("empty user accepted")
	}
}

func TestPickKind(t *testing.T) {
	cases := []struct {
		name     string
		sp       supply
		legacy   string
		canboso  bool
		delivery bool
		muse     bool
		account  bool
		want     string
	}{
		{"unmapped plan stays unsupported", supply{}, "", true, true, false, true, ""},
		{"legacy mapping still works", supply{}, "gmail", false, true, false, true, "gmail"},
		{"catalogue row wins", supply{Supplier: "canboso", Product: "p1", Ceiling: 987}, "", true, true, false, true, "canboso"},
		{"unconfigured channel falls back to legacy", supply{Supplier: "canboso"}, "gmail", false, true, false, true, "gmail"},
		{"unconfigured channel cannot claim a new plan", supply{Supplier: "canboso"}, "", false, true, false, true, ""},
		{"delivery row", supply{Supplier: "delivery_supplier", Product: "S_03", Ceiling: 60}, "", true, true, false, false, "delivery_supplier"},
		{"delivery row ignored when client missing", supply{Supplier: "delivery_supplier"}, "", true, false, false, true, ""},
		{"muse row", supply{Supplier: "muse_supplier", Product: "muse-1b", Ceiling: 2500}, "", false, false, true, false, "muse_supplier"},
		{"muse row ignored when client missing", supply{Supplier: "muse_supplier"}, "", false, false, false, false, ""},
	}
	for _, c := range cases {
		if got := pickKind(c.sp, c.legacy, c.canboso, c.delivery, c.muse, c.account); got != c.want {
			t.Fatalf("%s: pickKind=%q want %q", c.name, got, c.want)
		}
	}
}

func TestResolveKind(t *testing.T) {
	cases := []struct {
		name     string
		sp       supply
		legacy   string
		canboso  bool
		delivery bool
		muse     bool
		account  bool
		want     string
	}{
		{"format without a supplier is staff-delivered", supply{DeliveryKind: "link"}, "", true, true, false, true, "manual"},
		{"staff-delivered code plans work too", supply{DeliveryKind: "cdk"}, "", false, false, false, false, "manual"},
		{"legacy mapping outranks manual", supply{DeliveryKind: "link"}, "delivery_supplier", false, false, false, false, "delivery_supplier"},
		{"a named supplier never falls back to manual", supply{Supplier: "canboso", DeliveryKind: "cdk"}, "", false, true, false, true, ""},
		{"no format and no supplier stays unsupported", supply{}, "", true, true, false, true, ""},
		{"configured supplier still wins", supply{Supplier: "canboso", DeliveryKind: "cdk"}, "", true, true, false, true, "canboso"},
		{"configured muse supplier wins", supply{Supplier: "muse_supplier", DeliveryKind: "cdk"}, "", false, false, true, false, "muse_supplier"},
	}
	for _, c := range cases {
		if got := resolveKind(c.sp, c.legacy, c.canboso, c.delivery, c.muse, c.account); got != c.want {
			t.Fatalf("%s: resolveKind=%q want %q", c.name, got, c.want)
		}
	}
}

func TestParseCanbosoKeyFiles(t *testing.T) {
	got, e := ParseCanbosoKeyFiles(" key1=/run/integrations/canboso-key-1 , key4=/run/integrations/canboso-key-4 ")
	if e != nil {
		t.Fatal(e)
	}
	if len(got) != 2 || got[0].Name != "key1" || got[0].Path != "/run/integrations/canboso-key-1" || got[1].Name != "key4" {
		t.Fatal("unexpected parse", got)
	}
	for _, spec := range []string{"", "key1", "Key1=/a", "key1=", "= /a", "key1=/a,key1=/b", "key 1=/a"} {
		if _, e := ParseCanbosoKeyFiles(spec); e == nil {
			t.Fatal("accepted", spec)
		}
	}
}

func TestCanbosoOrderForDeliveryReplaysCompletedPurchase(t *testing.T) {
	var seenKey, seenProduct string
	c := canbosoFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/v2/telegram-buyer/purchase" {
			seenKey = r.Header.Get("Idempotency-Key")
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			seenProduct, _ = body["product_id"].(string)
			_, _ = w.Write([]byte(`{"success":true,"order":{"orderCode":"ORDER1A2B","status":"completed","productId":"p1","quantity":1,"delivery":{"accounts":[{"user":"buyer@example.com","password":"pw123","verifyEmail":"SECRET"}]},"payment":{"amount":8.42,"currency":"USD"}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"orders":[{"orderCode":"ORDER1A2B","status":"completed","quantity":1,"payment":{"amount":8.42,"currency":"USD"}}]}`))
	})
	order, e := canbosoOrderForDelivery(context.Background(), c, "p1", "cbx_ORDERID01", CanbosoOrder{Code: "ORDER1A2B", Status: "completed"})
	if e != nil {
		t.Fatal(e)
	}
	if seenKey != "cbx_ORDERID01" || seenProduct != "p1" {
		t.Fatal("recovery did not reuse the original idempotency key and product", seenKey, seenProduct)
	}
	if len(order.Delivery.Accounts) != 1 || order.Delivery.Accounts[0].VerifyEmail != "SECRET" {
		t.Fatal("delivery not recovered", order.Delivery)
	}
}

func TestCanbosoValueLabelsChatGPTTwoFactorSecret(t *testing.T) {
	value, e := canbosoValueFor("chatgpt-plus-1m", CanbosoAccount{User: "buyer@example.com", VerifyEmail: "FIXTURE2FA"})
	if e != nil || !strings.Contains(value, "2FA 密钥：FIXTURE2FA") || strings.Contains(value, "验证邮箱") {
		t.Fatal("ChatGPT credential label wrong", value, e)
	}
}

func TestCanbosoOrderForDeliveryRejectsDifferentReplayOrder(t *testing.T) {
	c := canbosoFixture(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"success":true,"order":{"orderCode":"ORDER9Z9Z","status":"completed","productId":"p1","quantity":1,"delivery":{"accounts":[{"user":"buyer@example.com"}]},"payment":{"amount":8.42,"currency":"USD"}}}`))
	})
	if _, e := canbosoOrderForDelivery(context.Background(), c, "p1", "cbx_ORDERID01", CanbosoOrder{Code: "ORDER1A2B", Status: "completed"}); e == nil {
		t.Fatal("replay from another supplier order was accepted")
	}
}

func TestCanbosoAccountResolution(t *testing.T) {
	first := &CanbosoSupplier{Key: testCanbosoKey}
	second := &CanbosoSupplier{Key: "tgb_ffffffffffffffffffffffffffffffffffffffff"}
	s := &Service{Canboso: first, CanbosoKeys: map[string]*CanbosoSupplier{"key4": second}}
	if s.CanbosoClient("") != first || s.CanbosoClient("key4") != second {
		t.Fatal("account not resolved")
	}
	if s.CanbosoClient("key2") != nil || s.CanbosoClient("missing") != nil {
		t.Fatal("unknown account resolved")
	}
	if !s.CanbosoHash(security.Hash(first.Key)) || !s.CanbosoHash(security.Hash(second.Key)) {
		t.Fatal("configured key hash rejected")
	}
	if s.CanbosoHash(security.Hash("tgb_0000000000000000000000000000000000000000")) {
		t.Fatal("foreign key hash accepted")
	}
	empty := &Service{}
	if empty.canbosoReady() || empty.CanbosoClient("key4") != nil {
		t.Fatal("empty service reports a ready canboso channel")
	}
}
