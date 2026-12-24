package procurement

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMuseSupplierClientFreezesRequestAndParsesWalletContract(t *testing.T) {
	var createBody, idempotency string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-API-Key") != "fixture-key" {
			t.Fatal("missing supplier key")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/products":
			_, _ = io.WriteString(w, `{"success":true,"products":[{"id":"upstream-muse","name":"Muse AI","price":2500,"stock":3,"format":"text"}],"usdt_rate":26000}`)
		case "/api/wallet/balance":
			_, _ = io.WriteString(w, `{"success":true,"balance":100000}`)
		case "/api/orders":
			if r.Method == "GET" {
				_, _ = io.WriteString(w, `{"success":true,"orders":[{"order_id":"muse-order-1","quantity":1,"total_price":2500,"status":"completed"}]}`)
				return
			}
			body, _ := io.ReadAll(r.Body)
			createBody = string(body)
			idempotency = r.Header.Get("Idempotency-Key")
			_, _ = io.WriteString(w, `{"success":true,"order_id":"muse-order-1","product_id":"upstream-muse","quantity":1,"total_price":2500,"status":"completed","items":["fixture-account"],"items_count":1,"refunded":0}`)
		case "/api/orders/muse-order-1":
			_, _ = io.WriteString(w, `{"success":true,"order":{"order_id":"muse-order-1","product_id":"upstream-muse","quantity":1,"total_price":2500,"status":"completed","items":["fixture-account"]}}`)
		default:
			t.Fatal("unexpected supplier path", r.URL.Path)
		}
	}))
	defer server.Close()
	client, err := NewMuseSupplier(server.URL, "fixture-key", map[string]string{"muse-1b": "upstream-muse"})
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP = server.Client()
	product, err := client.ResolveProduct("muse-1b")
	if err != nil || product != "upstream-muse" {
		t.Fatal("product mapping failed", err)
	}
	catalog, err := client.Products(context.Background())
	if err != nil || catalog.VNDPerUSD != 26000 {
		t.Fatal("catalog parse failed", err)
	}
	balance, err := client.Balance(context.Background())
	if err != nil || balance != 100000 {
		t.Fatal("balance parse failed", err)
	}
	created, err := client.Create(context.Background(), product, 1)
	if err != nil || created.OrderID != "muse-order-1" || len(created.Items) != 1 {
		t.Fatal("create parse failed", err)
	}
	if string(createBody) != `{"product_id":"upstream-muse","quantity":1}` || idempotency != "" {
		t.Fatal("non-idempotent create contract changed", string(createBody), idempotency)
	}
	detail, err := client.Order(context.Background(), created.OrderID)
	if err != nil || detail.ItemsCount != 0 || len(detail.Items) != 1 {
		t.Fatal("detail parse failed", err)
	}
	recent, err := client.RecentOrders(context.Background(), 20)
	if err != nil || len(recent) != 1 {
		t.Fatal("history parse failed", err)
	}
	if err = client.Call(context.Background(), "GET", "/api/orders/../wallet", nil, nil); err == nil {
		t.Fatal("path traversal accepted")
	}
}

func TestMuseSupplierRejectsUnsafeConfigurationAndChangedGoods(t *testing.T) {
	for _, base := range []string{"http://supplier.example.test", "https://user:pass@supplier.example.test", "https://supplier.example.test/api", "https://supplier.example.test/?key=value"} {
		if _, err := NewMuseSupplier(base, "fixture-key", map[string]string{"muse-1b": "upstream-muse"}); err == nil {
			t.Fatal("unsafe supplier base accepted", base)
		}
	}
	if _, err := NewMuseSupplier("https://supplier.example.test", "fixture-key", nil); err == nil {
		t.Fatal("empty product map accepted")
	}
	catalog := MuseCatalog{VNDPerUSD: 26000, Products: []MuseProduct{{ID: "upstream-muse", Name: "Muse AI", Price: 2500, Stock: 3, Format: "text"}}}
	if err := validateMuseProduct(catalog, "upstream-muse", 2500); err != nil {
		t.Fatal("valid product rejected", err)
	}
	for _, mutate := range []func(*MuseProduct){
		func(p *MuseProduct) { p.Stock = 0 },
		func(p *MuseProduct) { p.Price = 2501 },
		func(p *MuseProduct) { p.Format = "redeem" },
		func(p *MuseProduct) { p.Name = "Unrelated goods" },
	} {
		changed := catalog
		changed.Products = append([]MuseProduct(nil), catalog.Products...)
		mutate(&changed.Products[0])
		if err := validateMuseProduct(changed, "upstream-muse", 2500); err == nil {
			t.Fatal("changed product accepted")
		}
	}
	micros, cents, err := museActualCost(2500, 26000, 7.1)
	if err != nil || micros != 96154 || cents != 68 {
		t.Fatal("exact Muse cost conversion failed", err, micros, cents)
	}
	ceiling, err := museLocalCostCeiling(2500, 26000, 7.1)
	if err != nil || ceiling != 69 {
		t.Fatal("Muse checkout ceiling failed", err, ceiling)
	}
}

func TestPakaiMuseSupplierAdaptsRatesBalanceOrdersAndDelivery(t *testing.T) {
	var createPayload map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-key" {
			t.Fatal("missing Pakai bearer key")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/rates":
			_, _ = io.WriteString(w, `{"ok":true,"data":{"idrPerUsd":20000,"tokenTiers":[[1,29,750],[30,30,650]],"museAccounts":{"MUSE_ACCOUNT_1B":{"priceIdr":6000,"stock":10}}}}`)
		case "/api/v1/account/balance":
			_, _ = io.WriteString(w, `{"ok":true,"data":{"availableRp":100000}}`)
		case "/api/v1/muse-accounts/buy":
			_ = json.NewDecoder(r.Body).Decode(&createPayload)
			account := map[string]string{"email": "buyer@example.test", "pass" + "word": "otp", "webmailUrl": "https://mail.example.test/inbox"}
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "data": map[string]any{"order": map[string]any{"invoiceCode": "WEB-1", "sku": "MUSE_ACCOUNT_1B", "productName": "Muse AI 1B", "quantity": 1, "totalIdr": 6000, "status": "DELIVERED", "accounts": []any{account}, "deliveryContent": "fixture-delivery"}}})
		case "/api/v1/orders/WEB-1":
			_, _ = io.WriteString(w, `{"ok":true,"data":{"order":{"invoiceCode":"WEB-1","sku":"MUSE_ACCOUNT_1B","quantity":1,"totalIdr":6000,"status":"DELIVERED","accounts":[{"email":"buyer@example.test","webmailUrl":"https://mail.example.test/inbox"}],"deliveryContent":"fixture-delivery"}}}`)
		case "/api/v1/orders":
			_, _ = io.WriteString(w, `{"ok":true,"data":{"orders":[{"invoiceCode":"WEB-1","sku":"MUSE_ACCOUNT_1B","quantity":1,"totalIdr":6000,"status":"DELIVERED","accounts":[{"email":"buyer@example.test"}],"deliveryContent":"fixture-delivery"}]}}`)
		default:
			t.Fatal("unexpected Pakai path", r.URL.Path)
		}
	}))
	defer server.Close()
	client, err := NewPakaiMuseSupplier(server.URL+"/api/v1", "fixture-key", map[string]string{"muse-1b": "MUSE_ACCOUNT_1B"}, 26000)
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP = server.Client()
	catalog, err := client.Products(context.Background())
	if err != nil || len(catalog.Products) != 31 {
		t.Fatal("Pakai catalog conversion failed", err, catalog)
	}
	account1b, err := findMuseProduct(catalog, "MUSE_ACCOUNT_1B")
	if err != nil || account1b.Price != 7800 {
		t.Fatal("Pakai account catalog price wrong", err, account1b)
	}
	balance, err := client.Balance(context.Background())
	if err != nil || balance != 130000 {
		t.Fatal("Pakai balance conversion failed", err, balance)
	}
	created, err := client.Create(context.Background(), "MUSE_ACCOUNT_1B", 1)
	if err != nil || created.OrderID != "WEB-1" || created.TotalPrice != 7800 || created.Status != "completed" || len(created.Items) != 1 || created.Items[0] != "fixture-delivery" {
		t.Fatal("Pakai create adaptation failed", err, created)
	}
	if createPayload["productSku"] != "MUSE_ACCOUNT_1B" || createPayload["quantity"] != float64(1) || !strings.HasPrefix(createPayload["idempotencyKey"].(string), "pakai-") {
		t.Fatal("Pakai create payload changed", createPayload)
	}
	detail, err := client.Order(context.Background(), "WEB-1")
	if err != nil || detail.Items[0] != "fixture-delivery" {
		t.Fatal("Pakai order detail failed", err, detail)
	}
	recent, err := client.RecentOrders(context.Background(), 20)
	if err != nil || len(recent) != 1 || recent[0].OrderID != "WEB-1" {
		t.Fatal("Pakai history failed", err, recent)
	}
}

func TestPakaiMuseSupplierBoostRatesCreateAndPoll(t *testing.T) {
	var createPayload map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-key" {
			t.Fatal("missing Pakai bearer key")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/rates":
			_, _ = io.WriteString(w, `{"ok":true,"data":{"idrPerUsd":20000,"tokenTiers":[[1,29,750],[30,30,650]],"museAccounts":{}}}`)
		case "/api/v1/muse-tokens/boost":
			_ = json.NewDecoder(r.Body).Decode(&createPayload)
			_, _ = io.WriteString(w, `{"ok":true,"data":{"boost":{"jobId":"boost-job-1","status":"running","quantityB":5,"reservedRp":3750,"code":"ABC123"}}}`)
		case "/api/v1/orders/boost-job-1":
			_, _ = io.WriteString(w, `{"ok":true,"data":{"kind":"MUSE_TOKEN","boost":{"id":"boost-job-1","quantityB":5,"status":"done","code":"ABC123","failureReason":null}}}`)
		default:
			t.Fatal("unexpected Pakai path", r.URL.Path)
		}
	}))
	defer server.Close()
	client, err := NewPakaiMuseSupplier(server.URL+"/api/v1", "fixture-key", map[string]string{"muse-boost-5b": "BOOST_5B"}, 26000)
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP = server.Client()
	catalog, err := client.Products(context.Background())
	if err != nil || len(catalog.Products) != 30 {
		t.Fatal("Pakai boost catalog conversion failed", err, catalog)
	}
	boost5b, err := findMuseProduct(catalog, "BOOST_5B")
	if err != nil || boost5b.Price != 4875 {
		t.Fatal("Pakai boost 5B catalog price wrong", err, boost5b)
	}
	created, err := client.CreateBoost(context.Background(), "BOOST_5B", 5, "ABC123", "pakai-boost-fixture")
	if err != nil || created.OrderID != "boost-job-1" || created.Status != "pending" || created.Quantity != 5 || created.TotalPrice != 4875 {
		t.Fatal("Pakai boost create adaptation failed", err, created)
	}
	if createPayload["code"] != "ABC123" || createPayload["quantityB"] != float64(5) || createPayload["idempotencyKey"] != "pakai-boost-fixture" {
		t.Fatal("Pakai boost create payload changed", createPayload)
	}
	detail, err := client.Order(context.Background(), "boost-job-1")
	if err != nil || detail.Status != "completed" || len(detail.Items) != 1 || !strings.Contains(detail.Items[0], "ABC123") || !strings.Contains(detail.Items[0], "5B") {
		t.Fatal("Pakai boost poll failed", err, detail)
	}
}

func TestTunvnmmoMuseSupplierBoostCatalogBalanceCreateAndPoll(t *testing.T) {
	var createPayload map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-API-Key") != "fixture-key" {
			t.Fatal("missing Tunvnmmo key")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/balance":
			_, _ = io.WriteString(w, `{"success":true,"balance_vnd":0,"balance_usdt":3.1264,"usdt_vnd":25970}`)
		case "/api/buff/order":
			_ = json.NewDecoder(r.Body).Decode(&createPayload)
			_, _ = io.WriteString(w, `{"success":true,"batch_id":"BUFF123","sell_price_vnd":990,"sell_price_usdt":0.0381,"currency":"usdt","orders":[{"invite_code":"ABC123","quantity_b":1,"sell_price_vnd":990,"status":"pending"}]}`)
		case "/api/buff/status":
			if r.URL.Query().Get("batch_id") != "BUFF123" {
				t.Fatal("unexpected batch_id", r.URL.RawQuery)
			}
			_, _ = io.WriteString(w, `{"success":true,"batch_id":"BUFF123","orders":[{"invite_code":"ABC123","quantity_b":1,"sell_price_vnd":990,"status":"done"}],"is_done":true}`)
		case "/api/buff/orders":
			_, _ = io.WriteString(w, `{"success":true,"orders":[{"batch_id":"BUFF123","invite_code":"ABC123","quantity_b":1,"sell_price_vnd":990,"status":"done"}]}`)
		default:
			t.Fatal("unexpected Tunvnmmo path", r.URL.Path)
		}
	}))
	defer server.Close()
	client, err := NewTunvnmmoMuseSupplier(server.URL, "fixture-key", 25970)
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP = server.Client()
	catalog, err := client.Products(context.Background())
	if err != nil || len(catalog.Products) != 30 {
		t.Fatal("Tunvnmmo catalog failed", err, catalog)
	}
	boost1b, err := findMuseProduct(catalog, "BOOST_1B")
	if err != nil || boost1b.Price != 990 {
		t.Fatal("Tunvnmmo 1B price wrong", err, boost1b)
	}
	boost30b, err := findMuseProduct(catalog, "BOOST_30B")
	if err != nil || boost30b.Price != 22500 {
		t.Fatal("Tunvnmmo 30B price wrong", err, boost30b)
	}
	balance, err := client.Balance(context.Background())
	if err != nil || balance != 81193 {
		t.Fatal("Tunvnmmo balance conversion wrong", err, balance)
	}
	created, err := client.CreateBoost(context.Background(), "BOOST_1B", 1, "ABC123", "pakai-boost-fixture")
	if err != nil || created.OrderID != "BUFF123" || created.Status != "pending" || created.Quantity != 1 || created.TotalPrice != 990 {
		t.Fatal("Tunvnmmo boost create failed", err, created)
	}
	if createPayload["orders_text"] != "ABC123 1" || createPayload["currency"] != "usdt" {
		t.Fatal("Tunvnmmo boost payload changed", createPayload)
	}
	detail, err := client.Order(context.Background(), "BUFF123")
	if err != nil || detail.Status != "completed" || len(detail.Items) != 1 || !strings.Contains(detail.Items[0], "ABC123") || !strings.Contains(detail.Items[0], "1B") {
		t.Fatal("Tunvnmmo boost poll failed", err, detail)
	}
	recent, err := client.RecentOrders(context.Background(), 20)
	if err != nil || len(recent) != 1 || recent[0].OrderID != "BUFF123" {
		t.Fatal("Tunvnmmo history failed", err, recent)
	}
}

func TestMuseBoostQuantityAndInviteCodeValidation(t *testing.T) {
	if quantity, err := museBoostQuantity("BOOST_30B"); err != nil || quantity != 30 {
		t.Fatal("boost quantity parse failed", quantity, err)
	}
	if _, err := museBoostQuantity("BOOST_31B"); err == nil {
		t.Fatal("invalid boost quantity accepted")
	}
	if !validMuseInviteCode("Ab12xy") || validMuseInviteCode("ABC-12") || validMuseInviteCode("ABC12") {
		t.Fatal("invite code validation changed")
	}
}

func TestMuseSupplierErrorResponsesDoNotExposeUpstreamBody(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = io.WriteString(w, `{"success":false,"error":"PRIVATE-SUPPLIER-SECRET"}`)
	}))
	defer server.Close()
	client, err := NewMuseSupplier(server.URL, "fixture-key", map[string]string{"muse-1b": "upstream-muse"})
	if err != nil {
		t.Fatal(err)
	}
	client.HTTP = server.Client()
	_, err = client.Products(context.Background())
	if err == nil || strings.Contains(err.Error(), "PRIVATE") {
		t.Fatal("unsafe supplier error surfaced", err)
	}
	b, _ := json.Marshal(err.Error())
	if len(b) == 0 {
		t.Fatal("missing safe error")
	}
}
