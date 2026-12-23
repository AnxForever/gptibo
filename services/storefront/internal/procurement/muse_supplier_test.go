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
