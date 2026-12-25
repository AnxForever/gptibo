package procurement

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func hahaFixture(t *testing.T, h http.HandlerFunc) *HahaSMS {
	t.Helper()
	ts := httptest.NewTLSServer(h)
	t.Cleanup(ts.Close)
	return &HahaSMS{Base: ts.URL, Key: "fixture-key", CostCents: 150, HTTP: ts.Client()}
}

func TestHahaSMSClientContract(t *testing.T) {
	var paths []string
	var auths []string
	server := hahaFixture(t, func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.Method+" "+r.URL.Path)
		auths = append(auths, r.Header.Get("Authorization"))
		if r.Method == http.MethodPost {
			body, _ := io.ReadAll(r.Body)
			if strings.TrimSpace(string(body)) != "{}" {
				t.Fatal("unexpected post body", string(body))
			}
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/balance":
			_, _ = io.WriteString(w, `{"ok":true,"now":1,"card":{"quota":20,"used":3,"reserved":1,"remaining":17,"available":16,"status":"active"}}`)
		case "/sms/acquire":
			_, _ = io.WriteString(w, `{"ok":true,"now":1797826010000,"acquiring":false,"order":{"id":"msms_01J9X7K2A8","state":"waiting_sms","channel":"international","phone":"+66924784735","formattedPhone":"+66 924784735","region":"TH","countryName":"泰国","dialCode":"+66","smsCode":"","smsCount":0,"replaceCount":0,"maxReplaces":10,"replaceAvailableAt":1797826070000,"expiresAt":1797827210000,"createdAt":1797826010000,"receivedAt":0,"finishedAt":0,"error":""},"card":{"available":15,"reserved":1,"used":3,"remaining":17}}`)
		case "/sms/orders/msms_01J9X7K2A8":
			_, _ = io.WriteString(w, `{"ok":true,"now":1797826045000,"order":{"id":"msms_01J9X7K2A8","state":"received","phone":"+66924784735","formattedPhone":"+66 924784735","countryName":"泰国","smsCode":"527552","smsCount":1,"replaceCount":0,"maxReplaces":10,"replaceAvailableAt":1797826070000,"expiresAt":1797827210000,"receivedAt":1797826044200}}`)
		case "/sms/orders/msms_01J9X7K2A8/replace":
			_, _ = io.WriteString(w, `{"ok":true,"now":1797826075000,"receivedBeforeReplace":true,"smsCode":"654321","order":{"id":"msms_01J9X7K2A8","state":"received","phone":"+66924784735","formattedPhone":"+66 924784735","smsCode":"654321","smsCount":1,"replaceCount":1,"maxReplaces":10,"replaceAvailableAt":1797826070000,"expiresAt":1797827210000,"receivedAt":1797826075000}}`)
		case "/sms/orders/msms_01J9X7K2A8/cancel":
			_, _ = io.WriteString(w, `{"ok":true,"now":1797826075000}`)
		case "/sms/orders/msms_01J9X7K2A8/complete":
			_, _ = io.WriteString(w, `{"ok":true,"now":1797826075000}`)
		default:
			t.Fatal("unexpected supplier path", r.URL.Path)
		}
	})
	ctx := context.Background()
	balance, err := server.Balance(ctx)
	if err != nil || balance.Available != 16 || balance.Status != "active" {
		t.Fatal("balance parse failed", err, balance)
	}
	order, err := server.Acquire(ctx)
	if err != nil || order.ID != "msms_01J9X7K2A8" || order.State != "waiting_sms" || order.Phone != "+66924784735" {
		t.Fatal("acquire parse failed", err, order)
	}
	received, err := server.Order(ctx, order.ID)
	if err != nil || received.State != "received" || received.SMSCode != "527552" {
		t.Fatal("order parse failed", err, received)
	}
	replaced, gotCode, code, err := server.Replace(ctx, order.ID)
	if err != nil || !gotCode || code != "654321" || replaced.ReplaceCount != 1 {
		t.Fatal("replace parse failed", err, replaced, gotCode, code)
	}
	if err = server.Cancel(ctx, order.ID); err != nil {
		t.Fatal("cancel failed", err)
	}
	if err = server.Complete(ctx, order.ID); err != nil {
		t.Fatal("complete failed", err)
	}
	for _, auth := range auths {
		if auth != "Bearer fixture-key" {
			t.Fatal("missing bearer key")
		}
	}
	want := []string{"GET /balance", "POST /sms/acquire", "GET /sms/orders/msms_01J9X7K2A8", "POST /sms/orders/msms_01J9X7K2A8/replace", "POST /sms/orders/msms_01J9X7K2A8/cancel", "POST /sms/orders/msms_01J9X7K2A8/complete"}
	if strings.Join(paths, ",") != strings.Join(want, ",") {
		t.Fatal("unexpected request sequence", paths)
	}
}

func TestHahaSMSErrorMapping(t *testing.T) {
	cases := []struct {
		status int
		want   error
	}{
		{http.StatusBadRequest, ErrHahaInvalid},
		{http.StatusUnauthorized, ErrHahaAuth},
		{http.StatusForbidden, ErrHahaAuth},
		{http.StatusNotFound, ErrHahaNotFound},
		{http.StatusConflict, ErrHahaConflict},
		{http.StatusTooManyRequests, ErrHahaRate},
		{http.StatusServiceUnavailable, ErrHahaUnavailable},
	}
	for _, tc := range cases {
		server := hahaFixture(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, `{"ok":false,"error":"internal supplier detail"}`)
		})
		_, err := server.Acquire(context.Background())
		if !errors.Is(err, tc.want) {
			t.Fatalf("status %d: got %v want %v", tc.status, err, tc.want)
		}
	}
	server := hahaFixture(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"ok":true,"order":{"id":"../escape","state":"waiting_sms"}}`)
	})
	if _, err := server.Acquire(context.Background()); err == nil {
		t.Fatal("unsafe supplier order id accepted")
	}
}

func TestHahaSMSRejectsUnsafeConfigurationAndInput(t *testing.T) {
	for _, base := range []string{"http://supplier.example.test", "https://user:pass@supplier.example.test", "https://supplier.example.test/api/v2", "https://supplier.example.test/api/v1?x=1"} {
		if _, err := NewHahaSMS(base, "fixture-key", 150); err == nil {
			t.Fatal("unsafe base accepted", base)
		}
	}
	if _, err := NewHahaSMS("https://supplier.example.test/api/v1", "fixture-key", 0); err == nil {
		t.Fatal("zero cost accepted")
	}
	if _, err := NewHahaSMS("https://supplier.example.test/api/v1", "fixture-key", 150); err != nil {
		t.Fatal("valid configuration rejected", err)
	}
	for _, o := range []HahaOrder{
		{ID: "", State: "waiting_sms"},
		{ID: "msms_1", State: "unknown"},
		{ID: "msms_1", State: "waiting_sms", Phone: "not-a-phone"},
		{ID: "msms_1", State: "waiting_sms", FormattedPhone: "+1\r\n<script>"},
		{ID: "msms_1", State: "waiting_sms", ReplaceCount: -1},
	} {
		if _, err := normalizeHahaOrder(&o); err == nil {
			t.Fatal("unsafe order accepted", o)
		}
	}
	good := HahaOrder{ID: "msms_1", State: "received", Phone: "+66924784735", FormattedPhone: "+66 924784735", SMSCode: "527552"}
	if got, err := normalizeHahaOrder(&good); err != nil || got.SMSCode != "527552" {
		t.Fatal("valid order rejected", err)
	}
	badCode := good
	badCode.SMSCode = "<script>"
	if got, err := normalizeHahaOrder(&badCode); err != nil || got.SMSCode != "" {
		t.Fatal("unsafe sms code not cleared", err, got.SMSCode)
	}
	h := &HahaSMS{Base: "https://supplier.example.test/api/v1", Key: "fixture-key", HTTP: client(1)}
	if err := h.Cancel(context.Background(), "../escape"); err == nil {
		t.Fatal("path traversal accepted")
	}
}
