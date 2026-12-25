package integration_test

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	"gptibo/storefront/internal/delivery"
	"gptibo/storefront/internal/httpapi"
	"gptibo/storefront/internal/payments"
	"gptibo/storefront/internal/procurement"
	"gptibo/storefront/internal/security"
)

func TestHahaSMSCheckoutAcquireReceiveAndCancel(t *testing.T) {
	owner, app, a, _, _ := identityFixture(t)
	sender := &frozenMail{}
	pay := payments.Service{Store: app, Provider: &paymentFake{account: "fixture"}, Checkout: true, NotifyOrigin: testOrigin}
	service := &procurement.Service{Store: app, Auth: a, Delivery: delivery.Service{Store: app, Sender: sender, Origin: testOrigin}, EmailEnabled: true, PaymentReady: true, HahaSMSEnabled: true}
	client, e := procurement.NewHahaSMS("https://haha.example.test/api/v1", "fixture-key", 150)
	if e != nil {
		t.Fatal(e)
	}
	upstream := "waiting"
	now := time.Now()
	orderJSON := func(state, code string) map[string]any {
		o := map[string]any{"id": "msms_fixture01", "state": state, "phone": "+66924784735", "formattedPhone": "+66 924784735", "countryName": "泰国", "smsCount": 0, "replaceCount": 0, "maxReplaces": 10, "replaceAvailableAt": now.Add(time.Minute).UnixMilli(), "expiresAt": now.Add(20 * time.Minute).UnixMilli()}
		if code != "" {
			o["smsCode"] = code
			o["smsCount"] = 1
			o["receivedAt"] = now.UnixMilli()
		}
		return o
	}
	client.HTTP.Transport = rechargeTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer fixture-key" {
			t.Fatal("missing supplier key")
		}
		var data any
		switch r.URL.Path {
		case "/api/v1/balance":
			data = map[string]any{"ok": true, "card": map[string]any{"available": 5, "status": "active"}}
		case "/api/v1/sms/acquire":
			data = map[string]any{"ok": true, "order": orderJSON("waiting_sms", "")}
		case "/api/v1/sms/orders/msms_fixture01":
			if upstream == "received" {
				data = map[string]any{"ok": true, "order": orderJSON("received", "527552")}
			} else {
				data = map[string]any{"ok": true, "order": orderJSON("waiting_sms", "")}
			}
		case "/api/v1/sms/orders/msms_fixture01/complete", "/api/v1/sms/orders/msms_fixture01/cancel":
			data = map[string]any{"ok": true}
		default:
			t.Fatal("unexpected supplier path", r.URL.Path)
		}
		b, _ := json.Marshal(data)
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
	})
	service.HahaSMS = client
	h := httpapi.Router(app, "fixture", slog.New(slog.NewTextHandler(io.Discard, nil)), httpapi.Options{Origin: testOrigin, Auth: a, MailSender: sender, Payments: &pay, Procurement: service})
	buyer := &http.Cookie{Name: "__Host-sf_buyer", Value: security.Token()}
	create := func() string {
		out := object(t, request(h, "POST", "/api/orders", map[string]any{"plan": "codex-sms-once", "email": "buyer@example.test", "key": security.ID(), "expectedPrice": 1000}, buyer), 201)["order"].(map[string]any)
		id := out["id"].(string)
		execSQL(t, owner, `UPDATE orders SET payment_status='paid',status='session' WHERE id=$1`, id)
		return id
	}

	// 1. Acquire a number, then let the reconciler receive the code.
	id := create()
	acquired := object(t, request(h, "POST", "/api/orders/"+id+"/sms-actions", map[string]any{"action": "acquire-phone", "version": 0}, buyer), 200)["order"].(map[string]any)
	if acquired["status"] != "processing" || acquired["smsPhone"] != "+66 924784735" {
		t.Fatal("acquire did not assign a number", acquired)
	}
	if sms := acquired["sms"].(map[string]any); sms["state"] != "waiting" || sms["code"] != nil {
		t.Fatal("unexpected sms state before code", sms)
	}
	execSQL(t, owner, `UPDATE haha_sms_orders SET next_check_at=0 WHERE order_id=$1`, id)
	upstream = "received"
	if e := service.Reconcile(context.Background()); e != nil {
		t.Fatal(e)
	}
	detail := object(t, request(h, "GET", "/api/orders/"+id, nil, buyer), 200)["order"].(map[string]any)
	if detail["status"] != "success" {
		t.Fatal("code was not applied", detail)
	}
	if sms := detail["sms"].(map[string]any); sms["code"] != "527552" || sms["state"] != "received" && sms["state"] != "completed" {
		t.Fatal("sms code missing", sms)
	}

	// 2. A buyer may cancel after the hold window; the order ends without a code.
	id = create()
	acquired = object(t, request(h, "POST", "/api/orders/"+id+"/sms-actions", map[string]any{"action": "acquire-phone", "version": 0}, buyer), 200)["order"].(map[string]any)
	execSQL(t, owner, `UPDATE haha_sms_orders SET replace_available_at=0 WHERE order_id=$1`, id)
	cancelled := object(t, request(h, "POST", "/api/orders/"+id+"/sms-actions", map[string]any{"action": "cancel-sms", "version": acquired["version"]}, buyer), 200)["order"].(map[string]any)
	if cancelled["status"] != "failed" || cancelled["smsPhone"] != "+66 924784735" {
		t.Fatal("cancel did not end the order", cancelled)
	}
}
