package integration_test

import (
	"context"
	"encoding/json"
	"errors"
	"gptibo/storefront/internal/delivery"
	"gptibo/storefront/internal/httpapi"
	"gptibo/storefront/internal/orders"
	"gptibo/storefront/internal/payments"
	"gptibo/storefront/internal/procurement"
	"gptibo/storefront/internal/security"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestProcurementRecoversOriginalPurchaseAndFreezesDelivery(t *testing.T) {
	for _, kind := range []string{"gmail", "delivery_supplier"} {
		t.Run(kind, func(t *testing.T) {
			owner, app, a, base, authMail := identityFixture(t)
			admin := login(t, base, authMail, "admin", "")
			sender := &frozenMail{fail: true}
			pay := payments.Service{Store: app, Provider: &paymentFake{account: "fixture"}, Checkout: true, NotifyOrigin: testOrigin}
			service := &procurement.Service{Store: app, Auth: a, Delivery: delivery.Service{Store: app, Sender: sender, Origin: testOrigin}, EmailEnabled: true, PaymentReady: true, GmailEnabled: true, NYEnabled: true, GoodsID: 123, MaxCents: 400, FX: 7.026315789}
			createCalls, queryCalls := 0, 0
			ambiguous := true
			var bodies, keys []string
			plan := "gmail-account"
			if kind == "gmail" {
				service.AccountSupplier, _ = procurement.NewAccountSupplier("https://gmail.example.test", "12345", "fixture-secret")
				service.AccountSupplier.HTTP.Transport = rechargeTransport(func(r *http.Request) (*http.Response, error) {
					payload, _ := io.ReadAll(r.Body)
					var data any
					if r.Header.Get("X-Signature") != procurement.LegacySignature("12345", "fixture-secret", r.Header.Get("X-Timestamp"), string(payload)) {
						t.Fatal("invalid legacy signature")
					}
					switch r.URL.Path {
					case "/api/v3/goods/getDetail":
						data = map[string]any{"goodsId": 123, "name": "Gmail", "salesPrice": 3, "goodsType": 1, "status": 1, "skuType": 0, "stockCount": 10}
					case "/api/v3/order/create":
						createCalls++
						if ambiguous {
							return nil, errors.New("timeout after purchase")
						}
						data = map[string]any{"orderNumber": "original-gmail"}
					case "/api/v3/order/getDetail":
						queryCalls++
						var args map[string]any
						_ = json.Unmarshal(payload, &args)
						data = map[string]any{"orderNumber": "original-gmail", "outerNumber": args["outerNumber"], "count": 1, "status": 3, "money": 3, "retMoney": 0, "cards": []any{map[string]any{"cardId": "card-one", "cardNo": "delivered@example.test", "cardPwd": "fixture-password", "status": 0}}}
					default:
						t.Fatal("unexpected supplier path", r.URL.Path)
					}
					b, _ := json.Marshal(map[string]any{"code": 1000, "data": data})
					return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
				})
			} else {
				plan = "duolingo-12m"
				service.DeliverySupplier, _ = procurement.NewDeliverySupplier("https://delivery.example.test/api/v1", "fixture-key")
				service.DeliverySupplier.HTTP.Transport = rechargeTransport(func(r *http.Request) (*http.Response, error) {
					var data any
					switch r.URL.Path {
					case "/api/v1/products":
						data = map[string]any{"services": []any{map[string]any{"service_id": "S_03", "name": "Duolingo", "price": 0.38, "stock": 2}}}
					case "/api/v1/me":
						data = map[string]any{"wallet_balance": 20, "username": "fixture"}
					case "/api/v1/order":
						createCalls++
						b, _ := io.ReadAll(r.Body)
						bodies = append(bodies, string(b))
						keys = append(keys, r.Header.Get("Idempotency-Key"))
						if ambiguous {
							return nil, errors.New("timeout after charge")
						}
						data = map[string]any{"order_id": "original-ny", "order_status": "success"}
					case "/api/v1/order/original-ny":
						queryCalls++
						data = map[string]any{"order": map[string]any{"order_id": "original-ny", "service_id": "S_03", "requested_quantity": 1, "order_status": "success", "charged_amount": 0.38, "refunded_amount": 0, "net_charged_amount": 0.38, "delivered_quantity": 1, "partial_delivery": false, "delivered_products": []string{"FIXTURE-CDK"}}}
					default:
						t.Fatal("unexpected supplier path", r.URL.Path)
					}
					b, _ := json.Marshal(data)
					return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
				})
			}
			execSQL(t, owner, `INSERT INTO catalog_plans(id,product_id,name,price_cents,enabled,delivery_instructions) VALUES($1,'fixture','Fixture',1000,true,'领取说明')`, plan)
			h := httpapi.Router(app, "fixture", slog.New(slog.NewTextHandler(io.Discard, nil)), httpapi.Options{Origin: testOrigin, Auth: a, MailSender: sender, Payments: &pay, Procurement: service})
			buyer := &http.Cookie{Name: "__Host-sf_buyer", Value: security.Token()}
			out := object(t, request(h, "POST", "/api/orders", map[string]any{"plan": plan, "email": "buyer@example.test", "key": security.ID(), "expectedPrice": 1000}, buyer), 201)["order"].(map[string]any)
			id := out["id"].(string)
			execSQL(t, owner, `UPDATE orders SET payment_status='paid',status='session' WHERE id=$1`, id)
			if e := service.Fulfill(context.Background(), id); e == nil || createCalls != 1 {
				t.Fatal("unknown purchase lost", e)
			}
			if kind == "delivery_supplier" {
				execSQL(t, owner, `UPDATE delivery_supplier_orders SET next_check_at=0 WHERE order_id=$1`, id)
			}
			ambiguous = false
			if e := service.Fulfill(context.Background(), id); e == nil {
				t.Fatal("mail timeout missing")
			}
			if kind == "gmail" && createCalls != 1 {
				t.Fatal("AccountSupplier create retried")
			}
			if kind == "delivery_supplier" && (createCalls != 2 || keys[0] != keys[1] || bodies[0] != bodies[1]) {
				t.Fatal("DeliverySupplier changed original purchase request")
			}
			sender.fail = false
			if kind == "delivery_supplier" {
				execSQL(t, owner, `UPDATE delivery_supplier_orders SET next_check_at=0 WHERE order_id=$1`, id)
			}
			// Duplicate wakeups and periodic scans may race for the same order.
			var concurrent sync.WaitGroup
			errorsSeen := make(chan error, 8)
			for range 8 {
				concurrent.Add(1)
				go func() { defer concurrent.Done(); errorsSeen <- service.Fulfill(context.Background(), id) }()
			}
			concurrent.Wait()
			close(errorsSeen)
			for err := range errorsSeen {
				if err != nil {
					t.Fatal(err)
				}
			}
			if queryCalls != 1 || len(sender.bodies) != 2 || sender.bodies[0] != sender.bodies[1] {
				t.Fatal("purchase or delivery repeated")
			}
			o, e := orders.Get(context.Background(), app.DB, id, nil, false)
			if e != nil || o.Status != "success" {
				t.Fatal("delivery not completed", e)
			}
			suffix := "account_supplier"
			if kind == "delivery_supplier" {
				suffix = "delivery_supplier"
			}
			view := object(t, request(h, "GET", "/api/admin/orders/"+id+"/"+suffix, nil, admin), 200)["purchase"].(map[string]any)
			want := float64(300)
			if kind == "delivery_supplier" {
				want = 267
			}
			if view["actualCostCents"] != want {
				t.Fatal("cost snapshot wrong", view["actualCostCents"])
			}
			body, _ := json.Marshal(view)
			if strings.Contains(string(body), "fixture-password") || strings.Contains(string(body), "FIXTURE-CDK") {
				t.Fatal("supplier credentials leaked through admin summary")
			}
			object(t, request(h, "POST", "/api/admin/orders/"+id+"/"+suffix, map[string]any{"action": "confirm-not-purchased", "confirmed": true, "orderVersion": o.Version, "updatedAt": view["updatedAt"], "note": "不允许撤销已完成采购"}, admin), 409)
		})
	}
}
func TestCanbosoImmediateRecoveryAndDelivery(t *testing.T) {
	for _, scenario := range []string{"ambiguous-write", "completed-without-credentials"} {
		t.Run(scenario, func(t *testing.T) {
			owner, app, a, _, _ := identityFixture(t)
			sender := &frozenMail{}
			client, _ := procurement.NewCanbosoSupplier("https://canboso.example.test", "tgb_0123456789abcdef0123456789abcdef01234567")
			posts, histories := 0, 0
			var keys, bodies []string
			client.HTTP.Transport = rechargeTransport(func(r *http.Request) (*http.Response, error) {
				var data any
				switch r.URL.Path {
				case "/api/v2/telegram-buyer/products":
					data = map[string]any{"success": true, "products": []any{map[string]any{"productId": "p1", "name": "ChatGPT Plus", "productType": "account", "price": map[string]any{"amount": 8.42, "currency": "USD"}, "availability": map[string]any{"available": 10}}}}
				case "/api/v2/telegram-buyer/purchase":
					posts++
					raw, _ := io.ReadAll(r.Body)
					keys = append(keys, r.Header.Get("Idempotency-Key"))
					bodies = append(bodies, string(raw))
					if scenario == "ambiguous-write" && posts == 1 {
						return nil, errors.New("timeout after supplier accepted purchase")
					}
					empty := scenario == "completed-without-credentials" && posts == 1
					data = map[string]any{"success": true, "order": map[string]any{"orderCode": "ORDERA1B2", "status": "completed", "productId": "p1", "quantity": 1, "payment": map[string]any{"amount": 8.42, "currency": "USD"}, "delivery": map[string]any{"accounts": []any{map[string]any{"user": "buyer@example.test", "password": "fixture-password", "verifyEmail": "FIXTURE2FA"}}}}}
					if empty {
						data = map[string]any{"success": true, "order": map[string]any{"orderCode": "ORDERA1B2", "status": "completed", "productId": "p1", "quantity": 1, "payment": map[string]any{"amount": 8.42, "currency": "USD"}, "delivery": map[string]any{"accounts": []any{}}}}
					}
				case "/api/v2/telegram-buyer/orders":
					histories++
					data = map[string]any{"success": true, "orders": []any{map[string]any{"orderCode": "ORDERA1B2", "status": "completed", "quantity": 1, "payment": map[string]any{"amount": 8.42, "currency": "USD"}}}}
				default:
					t.Fatal("unexpected supplier path", r.URL.Path)
				}
				b, _ := json.Marshal(data)
				return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
			})
			service := &procurement.Service{Store: app, Auth: a, Delivery: delivery.Service{Store: app, Sender: sender, Origin: testOrigin}, Canboso: client, CanbosoEnabled: true, CanbosoFX: 6.7, EmailEnabled: true, PaymentReady: true}
			execSQL(t, owner, `INSERT INTO catalog_plans(id,product_id,name,price_cents,enabled,delivery_kind,delivery_instructions,supplier,supplier_product,supplier_ceiling_cents,supplier_account) VALUES('chatgpt-plus-1m','chatgpt','Plus',13000,true,'cdk','领取说明','canboso','p1',900,'')`)
			h := httpapi.Router(app, "fixture", slog.New(slog.NewTextHandler(io.Discard, nil)), httpapi.Options{Origin: testOrigin, Auth: a, MailSender: sender, Procurement: service})
			buyer := &http.Cookie{Name: "__Host-sf_buyer", Value: security.Token()}
			out := object(t, request(h, "POST", "/api/orders", map[string]any{"plan": "chatgpt-plus-1m", "email": "buyer@example.test", "key": security.ID(), "expectedPrice": 13000}, buyer), 201)["order"].(map[string]any)
			id := out["id"].(string)
			execSQL(t, owner, `UPDATE orders SET payment_status='paid',status='session' WHERE id=$1`, id)
			if scenario == "ambiguous-write" {
				if e := service.Fulfill(context.Background(), id); e == nil || posts != 1 {
					t.Fatal("ambiguous purchase not preserved", e)
				}
				execSQL(t, owner, `UPDATE canboso_orders SET next_check_at=0 WHERE order_id=$1`, id)
			} else if e := service.Fulfill(context.Background(), id); e != nil || posts != 1 {
				t.Fatal("empty completed delivery did not defer", e)
			}
			execSQL(t, owner, `UPDATE canboso_orders SET next_check_at=0 WHERE order_id=$1`, id)
			if e := service.Fulfill(context.Background(), id); e != nil {
				t.Fatal("recovery failed", e)
			}
			if posts != 2 || keys[0] != keys[1] || bodies[0] != bodies[1] {
				t.Fatal("recovery changed the original purchase", posts, keys, bodies)
			}
			if scenario == "completed-without-credentials" && histories != 1 {
				t.Fatal("completed history was not queried", histories)
			}
			o, e := orders.Get(context.Background(), app.DB, id, nil, false)
			if e != nil || o.Status != "success" || len(sender.bodies) != 1 {
				t.Fatal("delivery did not complete once", e, o.Status, len(sender.bodies))
			}
			view := object(t, request(h, "GET", "/api/orders/"+id, nil, buyer), 200)["order"].(map[string]any)
			delivery := view["delivery"].(map[string]any)
			if !strings.Contains(delivery["value"].(string), "2FA 密钥：FIXTURE2FA") || !strings.Contains(sender.bodies[0], "FIXTURE2FA") {
				t.Fatal("page and mail did not receive the same credentials", delivery, sender.bodies)
			}
			var usd, cost int64
			if e = owner.DB.QueryRow(context.Background(), `SELECT actual_usd_cents,actual_cost_cents FROM canboso_orders WHERE order_id=$1`, id).Scan(&usd, &cost); e != nil || usd != 842 || cost != 5641 {
				t.Fatal("wrong settled cost", usd, cost, e)
			}
		})
	}
}

func TestMuseSupplierAmbiguousCreateNeverReplaysAndAdminAttachmentRecovers(t *testing.T) {
	owner, app, a, h, authMail := identityFixture(t)
	admin := login(t, h, authMail, "admin", "")
	sender := &frozenMail{}
	client, _ := procurement.NewMuseSupplier("https://muse.example.test", "fixture-key", map[string]string{"muse-1b": "upstream-muse-1b"})
	createCalls, queryCalls := 0, 0
	loseCreate := true
	client.HTTP.Transport = rechargeTransport(func(r *http.Request) (*http.Response, error) {
		var data any
		switch r.URL.Path {
		case "/api/products":
			data = map[string]any{"success": true, "products": []any{map[string]any{"id": "upstream-muse-1b", "name": "Muse AI 1B", "price": 2500, "stock": 10, "format": "text"}}, "usdt_rate": 26000}
		case "/api/wallet/balance":
			data = map[string]any{"success": true, "balance": 100000}
		case "/api/orders":
			if r.Method == "GET" {
				data = map[string]any{"success": true, "orders": []any{map[string]any{"order_id": "muse-order-1", "product_name": "Muse AI 1B", "quantity": 1, "total_price": 2500, "status": "completed"}}}
				break
			}
			createCalls++
			body, _ := io.ReadAll(r.Body)
			if string(body) != `{"product_id":"upstream-muse-1b","quantity":1}` || r.Header.Get("Idempotency-Key") != "" {
				t.Fatal("Muse create changed the frozen request", string(body), r.Header.Get("Idempotency-Key"))
			}
			if loseCreate {
				return nil, errors.New("timeout after supplier accepted purchase")
			}
			data = map[string]any{"success": true, "order_id": "muse-order-1", "product_id": "upstream-muse-1b", "quantity": 1, "total_price": 2500, "status": "completed", "items": []string{"fixture@example.test\nfixture-mail-password\nfixture-account-password\nhttps://mail.example.test/inbox"}, "items_count": 1, "refunded": 0}
		case "/api/orders/muse-order-1":
			queryCalls++
			data = map[string]any{"success": true, "order": map[string]any{"order_id": "muse-order-1", "product_id": "upstream-muse-1b", "quantity": 1, "total_price": 2500, "status": "completed", "items": []string{"fixture@example.test\nfixture-mail-password\nfixture-account-password\nhttps://mail.example.test/inbox"}}}
		default:
			t.Fatal("unexpected Muse path", r.URL.Path)
		}
		b, _ := json.Marshal(data)
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
	})
	execSQL(t, owner, `UPDATE catalog_plans SET enabled=true,price_cents=990,supplier='muse_supplier',supplier_product='muse-1b',supplier_ceiling_cents=2500 WHERE id='muse-1b'`)
	pay := payments.Service{Store: app, Provider: &paymentFake{account: "fixture"}, Checkout: true, NotifyOrigin: testOrigin}
	service := &procurement.Service{Store: app, Auth: a, Delivery: delivery.Service{Store: app, Sender: sender, Origin: testOrigin}, EmailEnabled: true, PaymentReady: true, MuseEnabled: true, MuseSupplier: client, MuseFX: 7.1}
	router := httpapi.Router(app, "fixture", slog.New(slog.NewTextHandler(io.Discard, nil)), httpapi.Options{Origin: testOrigin, Auth: a, MailSender: sender, Payments: &pay, Procurement: service})
	buyer := &http.Cookie{Name: "__Host-sf_buyer", Value: security.Token()}
	out := object(t, request(router, "POST", "/api/orders", map[string]any{"plan": "muse-1b", "email": "buyer@example.test", "key": security.ID(), "expectedPrice": 990}, buyer), 201)["order"].(map[string]any)
	id := out["id"].(string)
	execSQL(t, owner, `UPDATE orders SET payment_status='paid',status='session' WHERE id=$1`, id)
	if e := service.Fulfill(context.Background(), id); e == nil || createCalls != 1 {
		t.Fatal("ambiguous Muse create was not parked", e, createCalls)
	}
	execSQL(t, owner, `UPDATE muse_supplier_orders SET next_check_at=0 WHERE order_id=$1`, id)
	if e := service.Fulfill(context.Background(), id); e != nil || createCalls != 1 {
		t.Fatal("Muse create was replayed without a supplier ID", e, createCalls)
	}
	view, e := service.View(context.Background(), "muse_supplier", id)
	if e != nil {
		t.Fatal(e)
	}
	purchase := view["purchase"].(map[string]any)
	updated := purchase["updatedAt"].(int64)
	o, e := orders.Get(context.Background(), app.DB, id, nil, false)
	if e != nil {
		t.Fatal(e)
	}
	if e = service.Act(context.Background(), "muse_supplier", id, admin.Value, procurement.AdminInput{Action: "attach-order", Confirmed: true, SupplierOrder: "muse-order-1", OrderVersion: &o.Version, Updated: &updated, Note: "已在供应商后台核对商品、数量、金额与交付内容"}); e != nil {
		t.Fatal(e)
	}
	execSQL(t, owner, `UPDATE muse_supplier_orders SET next_check_at=0 WHERE order_id=$1`, id)
	if e = service.Fulfill(context.Background(), id); e != nil {
		t.Fatal(e)
	}
	o, e = orders.Get(context.Background(), app.DB, id, nil, false)
	if e != nil || o.Status != "success" || createCalls != 1 || queryCalls != 1 || len(sender.bodies) != 1 {
		t.Fatal("Muse attachment did not recover exactly one purchase", e, o.Status, createCalls, queryCalls, len(sender.bodies))
	}
	var actualVND, actualUSD, cost int64
	if e = owner.DB.QueryRow(context.Background(), `SELECT actual_vnd,actual_usd_cents,actual_cost_cents FROM muse_supplier_orders WHERE order_id=$1`, id).Scan(&actualVND, &actualUSD, &cost); e != nil || actualVND != 2500 || actualUSD != 10 || cost != 68 {
		t.Fatal("Muse cost snapshot wrong", e, actualVND, actualUSD, cost)
	}
	body, _ := json.Marshal(view)
	if strings.Contains(string(body), "fixture-account-password") || strings.Contains(string(body), "fixture@example.test") {
		t.Fatal("Muse credentials leaked through admin summary")
	}
}

func TestMuseSupplierLowMarginBlocksCheckout(t *testing.T) {
	owner, app, a, h, authMail := identityFixture(t)
	_ = login(t, h, authMail, "admin", "")
	client, _ := procurement.NewMuseSupplier("https://muse.example.test", "fixture-key", map[string]string{"muse-1b": "upstream-muse-1b"})
	client.HTTP.Transport = rechargeTransport(func(r *http.Request) (*http.Response, error) {
		data := map[string]any{"success": true, "products": []any{map[string]any{"id": "upstream-muse-1b", "name": "Muse AI 1B", "price": 2500, "stock": 10, "format": "text"}}, "usdt_rate": 26000}
		b, _ := json.Marshal(data)
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
	})
	execSQL(t, owner, `UPDATE catalog_plans SET enabled=true,price_cents=50,supplier='muse_supplier',supplier_product='muse-1b',supplier_ceiling_cents=2500 WHERE id='muse-1b'`)
	pay := payments.Service{Store: app, Provider: &paymentFake{account: "fixture"}, Checkout: true, NotifyOrigin: testOrigin}
	service := &procurement.Service{Store: app, Auth: a, EmailEnabled: true, PaymentReady: true, MuseEnabled: true, MuseSupplier: client, MuseFX: 7.1}
	router := httpapi.Router(app, "fixture", slog.New(slog.NewTextHandler(io.Discard, nil)), httpapi.Options{Origin: testOrigin, Auth: a, Payments: &pay, Procurement: service})
	buyer := &http.Cookie{Name: "__Host-sf_buyer", Value: security.Token()}
	response := request(router, "POST", "/api/orders", map[string]any{"plan": "muse-1b", "email": "buyer@example.test", "key": security.ID(), "expectedPrice": 50}, buyer)
	if response.Code != 409 {
		t.Fatal("low-margin Muse checkout was not blocked", response.Code)
	}
}

func TestPakaiMuseBoostUsesInviteCodeAndDeliversCompletedJob(t *testing.T) {
	owner, app, a, h, authMail := identityFixture(t)
	_ = login(t, h, authMail, "admin", "")
	sender := &frozenMail{}
	client, _ := procurement.NewPakaiMuseSupplier("https://pakai.example.test/api/v1", "fixture-key", map[string]string{"muse-boost-1b": "BOOST_1B"}, 26000)
	createCalls, pollCalls := 0, 0
	client.HTTP.Transport = rechargeTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Authorization") != "Bearer fixture-key" {
			t.Fatal("missing Pakai bearer key")
		}
		var data any
		switch r.URL.Path {
		case "/api/v1/rates":
			data = map[string]any{"ok": true, "data": map[string]any{"idrPerUsd": 20000, "tokenTiers": [][]int64{{1, 29, 750}, {30, 30, 650}}, "museAccounts": map[string]any{}}}
		case "/api/v1/account/balance":
			data = map[string]any{"ok": true, "data": map[string]any{"availableRp": 100000}}
		case "/api/v1/muse-tokens/boost":
			createCalls++
			body, _ := io.ReadAll(r.Body)
			var payload map[string]any
			if json.Unmarshal(body, &payload) != nil || payload["code"] != "ABC123" || payload["quantityB"] != float64(1) || !strings.HasPrefix(payload["idempotencyKey"].(string), "pakai-boost-") {
				t.Fatal("Pakai boost payload changed", string(body))
			}
			data = map[string]any{"ok": true, "data": map[string]any{"boost": map[string]any{"jobId": "boost-job-1", "status": "running", "quantityB": 1, "reservedRp": 750, "code": "ABC123"}}}
		case "/api/v1/orders/boost-job-1":
			pollCalls++
			data = map[string]any{"ok": true, "data": map[string]any{"kind": "MUSE_TOKEN", "boost": map[string]any{"id": "boost-job-1", "quantityB": 1, "status": "done", "code": "ABC123"}}}
		default:
			t.Fatal("unexpected Pakai path", r.URL.Path)
		}
		b, _ := json.Marshal(data)
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
	})
	pay := payments.Service{Store: app, Provider: &paymentFake{account: "fixture"}, Checkout: true, NotifyOrigin: testOrigin}
	service := &procurement.Service{Store: app, Auth: a, Delivery: delivery.Service{Store: app, Sender: sender, Origin: testOrigin}, EmailEnabled: true, PaymentReady: true, MuseEnabled: true, MuseSupplier: client, MuseFX: 7.1}
	router := httpapi.Router(app, "fixture", slog.New(slog.NewTextHandler(io.Discard, nil)), httpapi.Options{Origin: testOrigin, Auth: a, MailSender: sender, Payments: &pay, Procurement: service})
	buyer := &http.Cookie{Name: "__Host-sf_buyer", Value: security.Token()}
	out := object(t, request(router, "POST", "/api/orders", map[string]any{"plan": "muse-boost-1b", "email": "buyer@example.test", "inviteCode": "ABC123", "key": security.ID(), "expectedPrice": 50}, buyer), 201)["order"].(map[string]any)
	id := out["id"].(string)
	execSQL(t, owner, `UPDATE orders SET payment_status='paid',status='session' WHERE id=$1`, id)
	if e := service.Fulfill(context.Background(), id); e != nil || createCalls != 1 {
		t.Fatal("Pakai boost create failed", e, createCalls)
	}
	execSQL(t, owner, `UPDATE muse_supplier_orders SET next_check_at=0 WHERE order_id=$1`, id)
	if e := service.Fulfill(context.Background(), id); e != nil {
		t.Fatal("Pakai boost poll failed", e)
	}
	o, e := orders.Get(context.Background(), app.DB, id, nil, false)
	if e != nil || o.Status != "success" || createCalls != 1 || pollCalls != 1 || len(sender.bodies) != 1 {
		t.Fatal("Pakai boost did not deliver exactly once", e, o.Status, createCalls, pollCalls, len(sender.bodies))
	}
	view := object(t, request(router, "GET", "/api/orders/"+id, nil, buyer), 200)["order"].(map[string]any)
	value := view["delivery"].(map[string]any)["value"].(string)
	if !strings.Contains(value, "ABC123") || !strings.Contains(value, "1B") {
		t.Fatal("Pakai boost delivery missing result", value)
	}
}

func TestDeliverySupplierReceiptRecoveryRequiresExactRejectedAttempt(t *testing.T) {
	owner, app, a, h, authMail := identityFixture(t)
	admin := login(t, h, authMail, "admin", "")
	client, _ := procurement.NewDeliverySupplier("https://delivery.example.test/api/v1", "fixture-key")
	client.HTTP.Transport = rechargeTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 400, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"error_code":"INVALID_IDEMPOTENCY_KEY"}`))}, nil
	})
	sender := &frozenMail{}
	s := &procurement.Service{Store: app, Auth: a, DeliverySupplier: client, Delivery: delivery.Service{Store: app, Sender: sender, Origin: testOrigin}}
	now := time.Now().UnixMilli()
	execSQL(t, owner, `INSERT INTO catalog_plans(id,product_id,name,price_cents) VALUES('duolingo-12m','duolingo','Duolingo',1000)`)
	execSQL(t, owner, `INSERT INTO orders(id,owner_hash,idempotency_key,plan,plan_name,price_cents,mode,payment_status,status,created_at,updated_at,last_event_id) VALUES('YMX-OLD','owner','key','duolingo-12m','Duolingo',1000,'live','paid','processing',$1,$1,'fixture')`, now)
	execSQL(t, owner, `INSERT INTO delivery_supplier_orders(order_id,service_id,credential_hash,request_key,request_body,max_usd_cents,cny_per_usd,instructions,state,attempted_at,updated_at) VALUES('YMX-OLD','S_03',$1,'ymx/YMX-OLD','{"service_id":"S_03","quantity":1}',38,7,'说明','unknown',$2,$2)`, security.Hash(client.Key), now)
	if e := s.Fulfill(context.Background(), "YMX-OLD"); e == nil {
		t.Fatal("explicit rejection lost")
	}
	v, e := s.View(context.Background(), "delivery_supplier", "YMX-OLD")
	if e != nil {
		t.Fatal(e)
	}
	updated := v["purchase"].(map[string]any)["updatedAt"].(int64)
	version := int64(1)
	e = s.Act(context.Background(), "delivery_supplier", "YMX-OLD", admin.Value, procurement.AdminInput{Action: "retry-rejected-receipt", Confirmed: true, OrderVersion: &version, Updated: &updated, Note: "已核对原编号明确被拒绝且未采购"})
	if e != nil {
		t.Fatal(e)
	}
	var key, state string
	if e = owner.DB.QueryRow(context.Background(), `SELECT request_key,state FROM delivery_supplier_orders WHERE order_id='YMX-OLD'`).Scan(&key, &state); e != nil || key != "ymx_YMX-OLD" || state != "prepared" {
		t.Fatal("legacy receipt not repaired", e)
	}
	e = s.Act(context.Background(), "delivery_supplier", "YMX-OLD", admin.Value, procurement.AdminInput{Action: "retry-rejected-receipt", Confirmed: true, OrderVersion: &version, Updated: &updated, Note: "重复修正不应再次生效"})
	if e == nil {
		t.Fatal("stale recovery accepted")
	}
}
