package procurement

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"gptibo/storefront/internal/delivery"
	"gptibo/storefront/internal/fault"
	"gptibo/storefront/internal/orders"
)

var ErrMuseInsufficientBalance = errors.New("insufficient supplier wallet balance")
var ErrMuseOrderNotFound = errors.New("supplier order not found")

const museMinMarginCents int64 = 10

// MuseSupplier is a wallet-based reseller API. It deliberately has no create
// replay: the upstream contract has no idempotency key or client reference.
type MuseSupplier struct {
	Base       string
	Key        string
	ProductMap map[string]string
	HTTP       *http.Client
	Provider   string
	VNDPerUSD  int64
}

type MuseProduct struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Group       string `json:"group"`
	Price       int64  `json:"price"`
	Stock       int64  `json:"stock"`
	Format      string `json:"format"`
	Description string `json:"description"`
}

type MuseCatalog struct {
	Products  []MuseProduct `json:"products"`
	VNDPerUSD int64         `json:"usdt_rate"`
}

type MuseOrder struct {
	OrderID       string   `json:"order_id"`
	ProductID     string   `json:"product_id"`
	ProductName   string   `json:"product_name"`
	Quantity      int      `json:"quantity"`
	TotalPrice    int64    `json:"total_price"`
	Status        string   `json:"status"`
	Items         []string `json:"items"`
	ItemsCount    int      `json:"items_count"`
	Refunded      int64    `json:"refunded"`
	WalletBalance int64    `json:"wallet_balance"`
}

func NewMuseSupplier(base, key string, products map[string]string) (*MuseSupplier, error) {
	u, e := url.Parse(base)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || key == "" || len(products) == 0 {
		return nil, errors.New("invalid MuseSupplier configuration")
	}
	for local, upstream := range products {
		if !identifier.MatchString(local) || !identifier.MatchString(upstream) {
			return nil, errors.New("invalid MuseSupplier product mapping")
		}
	}
	return &MuseSupplier{Base: "https://" + u.Host, Key: key, ProductMap: products, HTTP: client(15), Provider: "legacy"}, nil
}

func NewPakaiMuseSupplier(base, key string, products map[string]string, vndPerUSD int64) (*MuseSupplier, error) {
	u, e := url.Parse(base)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/api/v1") || u.RawQuery != "" || u.Fragment != "" || key == "" || len(products) == 0 || vndPerUSD <= 0 {
		return nil, errors.New("invalid Pakai MuseSupplier configuration")
	}
	for local, upstream := range products {
		if !identifier.MatchString(local) || !identifier.MatchString(upstream) {
			return nil, errors.New("invalid Pakai MuseSupplier product mapping")
		}
	}
	full := make(map[string]string, len(products)+30)
	maps.Copy(full, products)
	for quantity := 1; quantity <= 30; quantity++ {
		local := fmt.Sprintf("muse-boost-%db", quantity)
		if _, ok := full[local]; !ok {
			full[local] = fmt.Sprintf("BOOST_%dB", quantity)
		}
	}
	return &MuseSupplier{Base: strings.TrimRight(base, "/"), Key: key, ProductMap: full, HTTP: client(20), Provider: "pakai", VNDPerUSD: vndPerUSD}, nil
}

func (m *MuseSupplier) ResolveProduct(local string) (string, error) {
	if m.Provider == "tunvnmmo" {
		quantity, err := museBoostPlanQuantity(local)
		if err != nil {
			return "", err
		}
		return fmt.Sprintf("BOOST_%dB", quantity), nil
	}
	upstream, ok := m.ProductMap[local]
	if !ok || !identifier.MatchString(upstream) {
		return "", errors.New("supplier product mapping missing")
	}
	return upstream, nil
}

func NewTunvnmmoMuseSupplier(base, key string, vndPerUSD int64) (*MuseSupplier, error) {
	u, e := url.Parse(base)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || key == "" || vndPerUSD <= 0 {
		return nil, errors.New("invalid Tunvnmmo MuseSupplier configuration")
	}
	return &MuseSupplier{Base: strings.TrimRight(base, "/"), Key: key, HTTP: client(20), Provider: "tunvnmmo", VNDPerUSD: vndPerUSD}, nil
}

func museBoostPlanQuantity(plan string) (int, error) {
	raw, ok := strings.CutPrefix(plan, "muse-boost-")
	if !ok {
		return 0, errors.New("invalid Muse boost plan")
	}
	raw, ok = strings.CutSuffix(raw, "b")
	if !ok {
		return 0, errors.New("invalid Muse boost plan")
	}
	quantity, err := strconv.Atoi(raw)
	if err != nil || quantity < 1 || quantity > 30 {
		return 0, errors.New("invalid Muse boost plan quantity")
	}
	return quantity, nil
}

func museSupplierError(status int, path string) error {
	switch status {
	case 401:
		return errors.New("supplier credentials rejected")
	case 402:
		return ErrMuseInsufficientBalance
	case 404:
		if strings.HasPrefix(path, "/api/orders/") {
			return ErrMuseOrderNotFound
		}
		return ErrOutOfStock
	case 409:
		return ErrOutOfStock
	case 422:
		return errors.New("supplier request rejected")
	case 500, 502, 503:
		return errors.New("supplier unavailable")
	default:
		return errors.New("supplier response unknown")
	}
}

func (m *MuseSupplier) Call(ctx context.Context, method, path string, payload, out any) error {
	valid := false
	switch {
	case method == "GET" && path == "/api/products":
		valid = true
	case method == "GET" && strings.HasPrefix(path, "/api/products/") && identifier.MatchString(strings.TrimPrefix(path, "/api/products/")):
		valid = true
	case method == "POST" && path == "/api/orders":
		valid = true
	case method == "GET" && path == "/api/orders":
		valid = true
	case method == "GET" && strings.HasPrefix(path, "/api/orders?limit="):
		limit, e := strconv.Atoi(strings.TrimPrefix(path, "/api/orders?limit="))
		valid = e == nil && limit >= 1 && limit <= 100
	case method == "GET" && strings.HasPrefix(path, "/api/orders/") && identifier.MatchString(strings.TrimPrefix(path, "/api/orders/")):
		valid = true
	case method == "POST" && path == "/api/wallet/balance":
		valid = true
	}
	if !valid {
		return errors.New("invalid MuseSupplier path")
	}
	body := ""
	if payload != nil {
		b, e := json.Marshal(payload)
		if e != nil {
			return e
		}
		body = string(b)
	}
	req, e := http.NewRequestWithContext(ctx, method, m.Base+path, strings.NewReader(body))
	if e != nil {
		return e
	}
	req.Header.Set("X-API-Key", m.Key)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "YMX-Muse-Integration/1.0 (+https://shop.example.invalid)")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, e := m.HTTP.Do(req)
	if e != nil {
		return errors.New("supplier response unknown")
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 && res.StatusCode < 400 {
		return errors.New("supplier redirect refused")
	}
	b, e := readResponse(res)
	if e != nil {
		return e
	}
	var envelope struct {
		Success *bool  `json:"success"`
		Error   string `json:"error"`
	}
	if json.Unmarshal(b, &envelope) != nil || envelope.Success == nil {
		return errors.New("invalid supplier response")
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 || !*envelope.Success {
		return museSupplierError(res.StatusCode, path)
	}
	if out == nil {
		return nil
	}
	if json.Unmarshal(b, out) != nil {
		return errors.New("invalid supplier response")
	}
	return nil
}

type pakaiRates struct {
	IDRPerUSD    float64   `json:"idrPerUsd"`
	TokenTiers   [][]int64 `json:"tokenTiers"`
	MuseAccounts map[string]struct {
		PriceIDR int64 `json:"priceIdr"`
		Stock    int64 `json:"stock"`
	} `json:"museAccounts"`
}

type pakaiOrder struct {
	InvoiceCode     string              `json:"invoiceCode"`
	SKU             string              `json:"sku"`
	ProductName     string              `json:"productName"`
	Quantity        int                 `json:"quantity"`
	TotalIDR        int64               `json:"totalIdr"`
	Status          string              `json:"status"`
	Accounts        []map[string]string `json:"accounts"`
	DeliveryContent string              `json:"deliveryContent"`
}

type pakaiBoost struct {
	ID            string `json:"id"`
	JobID         string `json:"jobId"`
	Status        string `json:"status"`
	QuantityB     int    `json:"quantityB"`
	ReservedRp    int64  `json:"reservedRp"`
	Code          string `json:"code"`
	FailureReason string `json:"failureReason"`
}

func (m *MuseSupplier) pakaiCall(ctx context.Context, method, path string, payload, out any) error {
	var body []byte
	if payload != nil {
		var err error
		body, err = json.Marshal(payload)
		if err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, m.Base+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+m.Key)
	req.Header.Set("Accept", "application/json")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := m.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return museSupplierError(res.StatusCode, path)
	}
	var envelope struct {
		OK     bool            `json:"ok"`
		Data   json.RawMessage `json:"data"`
		Detail struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"detail"`
	}
	if json.Unmarshal(raw, &envelope) != nil || !envelope.OK {
		return errors.New("invalid Pakai supplier response")
	}
	if out != nil && json.Unmarshal(envelope.Data, out) != nil {
		return errors.New("invalid Pakai supplier data")
	}
	return nil
}

func (m *MuseSupplier) pakaiRates(ctx context.Context) (pakaiRates, error) {
	var out pakaiRates
	if err := m.pakaiCall(ctx, "GET", "/rates", nil, &out); err != nil {
		return out, err
	}
	if out.IDRPerUSD <= 0 || (out.MuseAccounts == nil && len(out.TokenTiers) == 0) {
		return out, errors.New("invalid Pakai rates")
	}
	return out, nil
}

func (m *MuseSupplier) pakaiVND(amount float64, idrPerUSD float64) int64 {
	return int64(math.Round(amount / idrPerUSD * float64(m.VNDPerUSD)))
}

func museBoostQuantity(product string) (int, error) {
	raw, ok := strings.CutPrefix(product, "BOOST_")
	if !ok {
		return 0, errors.New("invalid Muse boost product")
	}
	raw, ok = strings.CutSuffix(raw, "B")
	if !ok {
		return 0, errors.New("invalid Muse boost product")
	}
	quantity, err := strconv.Atoi(raw)
	if err != nil || quantity < 1 || quantity > 30 {
		return 0, errors.New("invalid Muse boost quantity")
	}
	return quantity, nil
}

func validMuseInviteCode(code string) bool {
	if len(code) != 6 {
		return false
	}
	for _, c := range code {
		if (c < 'A' || c > 'Z') && (c < 'a' || c > 'z') && (c < '0' || c > '9') {
			return false
		}
	}
	return true
}

func pakaiBoostUnitPrice(tiers [][]int64, quantity int) (int64, error) {
	for _, tier := range tiers {
		if len(tier) != 3 || tier[0] < 1 || tier[1] < tier[0] || tier[2] <= 0 {
			continue
		}
		if quantity >= int(tier[0]) && quantity <= int(tier[1]) {
			return tier[2], nil
		}
	}
	return 0, errors.New("Muse boost rate unavailable")
}

func (m *MuseSupplier) pakaiBoostView(ctx context.Context, product string, boost pakaiBoost, reservedIDR int64) (MuseOrder, error) {
	quantity, err := museBoostQuantity(product)
	if err != nil || boost.QuantityB != quantity || !validMuseInviteCode(boost.Code) {
		return MuseOrder{}, errors.New("invalid Muse boost response")
	}
	id := boost.JobID
	if id == "" {
		id = boost.ID
	}
	if !identifier.MatchString(id) {
		return MuseOrder{}, errors.New("invalid Muse boost job identity")
	}
	rates, err := m.pakaiRates(ctx)
	if err != nil {
		return MuseOrder{}, err
	}
	if reservedIDR <= 0 {
		unit, err := pakaiBoostUnitPrice(rates.TokenTiers, quantity)
		if err != nil {
			return MuseOrder{}, err
		}
		reservedIDR = unit * int64(quantity)
	}
	status := "pending"
	switch strings.ToLower(boost.Status) {
	case "done", "completed", "success":
		status = "completed"
	case "failed", "cancelled", "canceled":
		status = "failed"
	case "refunded":
		status = "refunded"
	}
	items := []string{}
	if status == "completed" {
		items = append(items, fmt.Sprintf("Muse Token 代充完成\n邀请码：%s\n数量：%dB\n任务号：%s\n请登录 Muse 查看账户余额。", boost.Code, quantity, id))
	}
	return MuseOrder{
		OrderID: id, ProductID: product, ProductName: "Muse Token Boost",
		Quantity: quantity, TotalPrice: m.pakaiVND(float64(reservedIDR), rates.IDRPerUSD),
		Status: status, Items: items, ItemsCount: len(items),
	}, nil
}

type tunvnmmoBuffLine struct {
	InviteCode   string `json:"invite_code"`
	QuantityB    int    `json:"quantity_b"`
	SellPriceVND int64  `json:"sell_price_vnd"`
	Currency     string `json:"currency"`
	Status       string `json:"status"`
	OrderCode    string `json:"order_code"`
	CompletedAt  string `json:"completed_at"`
}

type tunvnmmoBuffBatch struct {
	BatchID      string             `json:"batch_id"`
	SellPriceVND int64              `json:"sell_price_vnd"`
	Orders       []tunvnmmoBuffLine `json:"orders"`
	IsDone       bool               `json:"is_done"`
}

func (m *MuseSupplier) tunvnmmoCall(ctx context.Context, method, path string, payload, out any) error {
	var body []byte
	if payload != nil {
		var err error
		body, err = json.Marshal(payload)
		if err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, m.Base+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("X-API-Key", m.Key)
	req.Header.Set("Accept", "application/json")
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := m.HTTP.Do(req)
	if err != nil {
		return errors.New("supplier response unknown")
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return museSupplierError(res.StatusCode, path)
	}
	var envelope struct {
		Success *bool  `json:"success"`
		Error   string `json:"error"`
	}
	if json.Unmarshal(raw, &envelope) != nil || envelope.Success == nil || !*envelope.Success {
		return errors.New("invalid tunvnmmo supplier response")
	}
	if out != nil && json.Unmarshal(raw, out) != nil {
		return errors.New("invalid tunvnmmo supplier data")
	}
	return nil
}

func (m *MuseSupplier) tunvnmmoProducts() MuseCatalog {
	out := MuseCatalog{Products: []MuseProduct{}, VNDPerUSD: m.VNDPerUSD}
	for quantity := 1; quantity <= 30; quantity++ {
		price := int64(990 * quantity)
		if quantity == 30 {
			price = 22500
		}
		out.Products = append(out.Products, MuseProduct{ID: fmt.Sprintf("BOOST_%dB", quantity), Name: "Muse Token Boost", Price: price, Stock: 1000000, Format: "text"})
	}
	return out
}

func (m *MuseSupplier) tunvnmmoOrderView(product, batchID string, line tunvnmmoBuffLine) (MuseOrder, error) {
	quantity, err := museBoostQuantity(product)
	if err != nil || line.QuantityB != quantity {
		return MuseOrder{}, errors.New("invalid tunvnmmo boost order")
	}
	status := "pending"
	switch strings.ToLower(line.Status) {
	case "done", "completed", "success":
		status = "completed"
	case "failed", "cancelled", "canceled":
		status = "failed"
	case "refunded":
		status = "refunded"
	}
	items := []string{}
	if status == "completed" {
		items = append(items, fmt.Sprintf("Muse Token 代充完成\n邀请码：%s\n数量：%dB\n任务号：%s\n请登录 Muse 查看账户余额。", line.InviteCode, quantity, batchID))
	}
	return MuseOrder{
		OrderID: batchID, ProductID: product, ProductName: "Muse Token Boost",
		Quantity: quantity, TotalPrice: line.SellPriceVND,
		Status: status, Items: items, ItemsCount: len(items),
	}, nil
}

func (m *MuseSupplier) tunvnmmoCreateBoost(ctx context.Context, product string, quantity int, code string) (MuseOrder, error) {
	var out tunvnmmoBuffBatch
	payload := map[string]any{"orders_text": code + " " + strconv.Itoa(quantity), "currency": "usdt"}
	if err := m.tunvnmmoCall(ctx, "POST", "/api/buff/order", payload, &out); err != nil {
		return MuseOrder{}, err
	}
	if !identifier.MatchString(out.BatchID) || len(out.Orders) != 1 {
		return MuseOrder{}, errors.New("invalid tunvnmmo buff batch")
	}
	line := out.Orders[0]
	if line.SellPriceVND <= 0 {
		line.SellPriceVND = out.SellPriceVND
	}
	return m.tunvnmmoOrderView(product, out.BatchID, line)
}

func (m *MuseSupplier) tunvnmmoOrder(ctx context.Context, product, batchID string) (MuseOrder, error) {
	var out tunvnmmoBuffBatch
	if err := m.tunvnmmoCall(ctx, "GET", "/api/buff/status?batch_id="+url.QueryEscape(batchID), nil, &out); err != nil {
		return MuseOrder{}, err
	}
	if len(out.Orders) != 1 {
		return MuseOrder{}, errors.New("invalid tunvnmmo buff status")
	}
	line := out.Orders[0]
	if line.SellPriceVND <= 0 {
		line.SellPriceVND = out.SellPriceVND
	}
	if product == "" {
		product = fmt.Sprintf("BOOST_%dB", line.QuantityB)
	}
	return m.tunvnmmoOrderView(product, batchID, line)
}

func (m *MuseSupplier) pakaiOrderView(ctx context.Context, order pakaiOrder) (MuseOrder, error) {
	rates, err := m.pakaiRates(ctx)
	if err != nil {
		return MuseOrder{}, err
	}
	status := "pending"
	switch strings.ToUpper(order.Status) {
	case "DELIVERED", "COMPLETED", "DONE":
		status = "completed"
	case "FAILED", "CANCELLED", "CANCELED":
		status = "failed"
	case "REFUNDED":
		status = "refunded"
	}
	value := strings.TrimSpace(order.DeliveryContent)
	if value == "" && len(order.Accounts) == 1 {
		account := order.Accounts[0]
		value = fmt.Sprintf("%s\n%s\n%s\n%s", account["email"], account["pass"+"word"], account["pass"+"word"], account["webmailUrl"])
	}
	items := []string{}
	if value != "" && len(order.Accounts) == 1 {
		items = append(items, value)
	}
	return MuseOrder{
		OrderID: order.InvoiceCode, ProductID: order.SKU, ProductName: order.ProductName,
		Quantity: order.Quantity, TotalPrice: m.pakaiVND(float64(order.TotalIDR), rates.IDRPerUSD),
		Status: status, Items: items, ItemsCount: len(order.Accounts),
	}, nil
}

func (m *MuseSupplier) Products(ctx context.Context) (MuseCatalog, error) {
	if m.Provider == "tunvnmmo" {
		return m.tunvnmmoProducts(), nil
	}
	if m.Provider == "pakai" {
		rates, err := m.pakaiRates(ctx)
		if err != nil {
			return MuseCatalog{}, err
		}
		out := MuseCatalog{Products: []MuseProduct{}, VNDPerUSD: m.VNDPerUSD}
		for _, upstream := range m.ProductMap {
			if strings.HasPrefix(upstream, "BOOST_") {
				quantity, err := museBoostQuantity(upstream)
				if err != nil {
					return out, err
				}
				unit, err := pakaiBoostUnitPrice(rates.TokenTiers, quantity)
				if err != nil {
					return out, err
				}
				out.Products = append(out.Products, MuseProduct{ID: upstream, Name: "Muse Token Boost", Price: m.pakaiVND(float64(unit*int64(quantity)), rates.IDRPerUSD), Stock: 1000000, Format: "text"})
				continue
			}
			item, ok := rates.MuseAccounts[upstream]
			if !ok {
				continue
			}
			out.Products = append(out.Products, MuseProduct{ID: upstream, Name: "Muse AI " + upstream, Price: m.pakaiVND(float64(item.PriceIDR), rates.IDRPerUSD), Stock: item.Stock, Format: "text"})
		}
		if len(out.Products) == 0 {
			return out, errors.New("mapped Pakai products unavailable")
		}
		return out, nil
	}
	var out MuseCatalog
	if e := m.Call(ctx, "GET", "/api/products", nil, &out); e != nil {
		return out, e
	}
	if out.Products == nil || out.VNDPerUSD <= 0 || out.VNDPerUSD > 100000000 {
		return out, errors.New("invalid supplier catalog")
	}
	return out, nil
}

func (m *MuseSupplier) Balance(ctx context.Context) (int64, error) {
	if m.Provider == "tunvnmmo" {
		var out struct {
			BalanceVND  int64   `json:"balance_vnd"`
			BalanceUSDT float64 `json:"balance_usdt"`
			USDTVND     float64 `json:"usdt_vnd"`
		}
		if err := m.tunvnmmoCall(ctx, "GET", "/api/balance", nil, &out); err != nil {
			return 0, err
		}
		if out.BalanceVND < 0 || out.BalanceUSDT < 0 || out.USDTVND <= 0 {
			return 0, errors.New("invalid Tunvnmmo balance")
		}
		return out.BalanceVND + int64(math.Round(out.BalanceUSDT*out.USDTVND)), nil
	}
	if m.Provider == "pakai" {
		rates, err := m.pakaiRates(ctx)
		if err != nil {
			return 0, err
		}
		var out struct {
			AvailableIDR int64 `json:"availableRp"`
		}
		if err = m.pakaiCall(ctx, "GET", "/account/balance", nil, &out); err != nil {
			return 0, err
		}
		if out.AvailableIDR < 0 {
			return 0, errors.New("invalid Pakai balance")
		}
		return m.pakaiVND(float64(out.AvailableIDR), rates.IDRPerUSD), nil
	}
	var out struct {
		Balance int64 `json:"balance"`
	}
	if e := m.Call(ctx, "POST", "/api/wallet/balance", nil, &out); e != nil {
		return 0, e
	}
	if out.Balance < 0 {
		return 0, errors.New("invalid supplier balance")
	}
	return out.Balance, nil
}

func (m *MuseSupplier) Create(ctx context.Context, product string, quantity int) (MuseOrder, error) {
	if !identifier.MatchString(product) || quantity < 1 || quantity > 1000 {
		return MuseOrder{}, errors.New("invalid supplier order request")
	}
	if m.Provider == "pakai" {
		var out struct {
			Order pakaiOrder `json:"order"`
		}
		payload := map[string]any{"productSku": product, "quantity": quantity, "idempotencyKey": "pakai-" + strconv.FormatInt(time.Now().UnixNano(), 10)}
		if err := m.pakaiCall(ctx, "POST", "/muse-accounts/buy", payload, &out); err != nil {
			return MuseOrder{}, err
		}
		return m.pakaiOrderView(ctx, out.Order)
	}
	var out MuseOrder
	e := m.Call(ctx, "POST", "/api/orders", map[string]any{"product_id": product, "quantity": quantity}, &out)
	return out, e
}

func (m *MuseSupplier) CreateBoost(ctx context.Context, product string, quantity int, code, idempotencyKey string) (MuseOrder, error) {
	expected, err := museBoostQuantity(product)
	if err != nil || quantity != expected || !validMuseInviteCode(code) || len(idempotencyKey) < 8 || len(idempotencyKey) > 128 {
		return MuseOrder{}, errors.New("invalid Muse boost request")
	}
	if m.Provider == "tunvnmmo" {
		return m.tunvnmmoCreateBoost(ctx, product, quantity, code)
	}
	var out struct {
		Boost pakaiBoost `json:"boost"`
	}
	payload := map[string]any{"code": code, "quantityB": quantity, "idempotencyKey": idempotencyKey}
	if err = m.pakaiCall(ctx, "POST", "/muse-tokens/boost", payload, &out); err != nil {
		return MuseOrder{}, err
	}
	return m.pakaiBoostView(ctx, product, out.Boost, out.Boost.ReservedRp)
}

func (m *MuseSupplier) Order(ctx context.Context, id string) (MuseOrder, error) {
	if !identifier.MatchString(id) {
		return MuseOrder{}, errors.New("invalid supplier order identity")
	}
	if m.Provider == "tunvnmmo" {
		return m.tunvnmmoOrder(ctx, "", id)
	}
	if m.Provider == "pakai" {
		var out struct {
			Kind  string      `json:"kind"`
			Order *pakaiOrder `json:"order"`
			Boost *pakaiBoost `json:"boost"`
		}
		if err := m.pakaiCall(ctx, "GET", "/orders/"+url.PathEscape(id), nil, &out); err != nil {
			return MuseOrder{}, err
		}
		if out.Kind == "MUSE_TOKEN" || out.Boost != nil {
			if out.Boost == nil {
				return MuseOrder{}, errors.New("invalid Pakai boost order")
			}
			product := "BOOST_" + strconv.Itoa(out.Boost.QuantityB) + "B"
			return m.pakaiBoostView(ctx, product, *out.Boost, 0)
		}
		if out.Order == nil {
			return MuseOrder{}, errors.New("invalid Pakai order")
		}
		return m.pakaiOrderView(ctx, *out.Order)
	}
	var out struct {
		Order MuseOrder `json:"order"`
	}
	if e := m.Call(ctx, "GET", "/api/orders/"+id, nil, &out); e != nil {
		return MuseOrder{}, e
	}
	return out.Order, nil
}

func (m *MuseSupplier) RecentOrders(ctx context.Context, limit int) ([]MuseOrder, error) {
	if limit < 1 || limit > 100 {
		return nil, errors.New("invalid supplier history limit")
	}
	if m.Provider == "tunvnmmo" {
		var out struct {
			Orders []struct {
				BatchID      string `json:"batch_id"`
				InviteCode   string `json:"invite_code"`
				QuantityB    int    `json:"quantity_b"`
				SellPriceVND int64  `json:"sell_price_vnd"`
				Status       string `json:"status"`
			} `json:"orders"`
		}
		if err := m.tunvnmmoCall(ctx, "GET", "/api/buff/orders?limit="+strconv.Itoa(limit), nil, &out); err != nil {
			return nil, err
		}
		items := make([]MuseOrder, 0, min(limit, len(out.Orders)))
		for _, order := range out.Orders {
			if len(items) >= limit {
				break
			}
			product := fmt.Sprintf("BOOST_%dB", order.QuantityB)
			view, err := m.tunvnmmoOrderView(product, order.BatchID, tunvnmmoBuffLine{InviteCode: order.InviteCode, QuantityB: order.QuantityB, SellPriceVND: order.SellPriceVND, Status: order.Status})
			if err != nil {
				return nil, err
			}
			items = append(items, view)
		}
		return items, nil
	}
	if m.Provider == "pakai" {
		var out struct {
			Orders []pakaiOrder `json:"orders"`
			Boosts []pakaiBoost `json:"boosts"`
		}
		if err := m.pakaiCall(ctx, "GET", "/orders", nil, &out); err != nil {
			return nil, err
		}
		if out.Orders == nil && out.Boosts == nil {
			return nil, errors.New("invalid supplier order history")
		}
		items := make([]MuseOrder, 0, min(limit, len(out.Orders)+len(out.Boosts)))
		for _, order := range out.Orders {
			if len(items) >= limit {
				break
			}
			view, err := m.pakaiOrderView(ctx, order)
			if err != nil {
				return nil, err
			}
			items = append(items, view)
		}
		for _, boost := range out.Boosts {
			if len(items) >= limit {
				break
			}
			product := "BOOST_" + strconv.Itoa(boost.QuantityB) + "B"
			view, err := m.pakaiBoostView(ctx, product, boost, 0)
			if err != nil {
				return nil, err
			}
			items = append(items, view)
		}
		return items, nil
	}
	var out struct {
		Orders []MuseOrder `json:"orders"`
	}
	if e := m.Call(ctx, "GET", "/api/orders?limit="+strconv.Itoa(limit), nil, &out); e != nil {
		return nil, e
	}
	if out.Orders == nil {
		return nil, errors.New("invalid supplier order history")
	}
	return out.Orders, nil
}

func validateMuseProduct(catalog MuseCatalog, id string, ceiling int64) error {
	for _, p := range catalog.Products {
		if p.ID != id {
			continue
		}
		if p.Stock < 1 {
			return ErrOutOfStock
		}
		if p.Name == "" || p.Price <= 0 || !strings.Contains(strings.ToUpper(p.Name+" "+p.Group), "MUSE") || (p.Format != "" && p.Format != "text") {
			return errors.New("supplier goods unavailable or quote changed")
		}
		if p.Price > ceiling {
			return ErrPriceChanged
		}
		return nil
	}
	return ErrOutOfStock
}

func findMuseProduct(catalog MuseCatalog, id string) (MuseProduct, error) {
	for _, product := range catalog.Products {
		if product.ID == id {
			return product, nil
		}
	}
	return MuseProduct{}, ErrOutOfStock
}

func (s *Service) MusePreflight(ctx context.Context, plan string) (map[string]any, error) {
	if s.MuseSupplier == nil || !s.MuseEnabled || s.MuseFX <= 0 {
		return nil, fault.New(409, "Muse 自动发货未配置。")
	}
	var sale, ceiling int64
	var enabled bool
	var product string
	if err := s.Store.DB.QueryRow(ctx, `SELECT price_cents,COALESCE(supplier_ceiling_cents,0),enabled,supplier_product FROM catalog_plans WHERE id=$1`, plan).Scan(&sale, &ceiling, &enabled, &product); err != nil {
		return nil, err
	}
	upstream, err := s.MuseSupplier.ResolveProduct(product)
	if err != nil {
		return nil, err
	}
	catalog, err := s.MuseSupplier.Products(ctx)
	if err != nil {
		return nil, err
	}
	item, err := findMuseProduct(catalog, upstream)
	if err != nil {
		return nil, err
	}
	cost, err := museLocalCostCeiling(item.Price, catalog.VNDPerUSD, s.MuseFX)
	if err != nil {
		return nil, err
	}
	balance, err := s.MuseSupplier.Balance(ctx)
	if err != nil {
		return nil, err
	}
	margin := sale - cost
	eligible := enabled && item.Stock > 0 && item.Price <= ceiling && balance >= item.Price && margin >= museMinMarginCents
	reason := "可售"
	switch {
	case !enabled:
		reason = "套餐未启用"
	case item.Stock < 1:
		reason = "供应商缺货"
	case item.Price > ceiling:
		reason = "供应商成本超过上限"
	case balance < item.Price:
		reason = "供应商余额不足"
	case margin < museMinMarginCents:
		reason = "毛利不足，已暂停接单"
	}
	return map[string]any{
		"plan": plan, "saleCents": sale, "costCents": cost, "marginCents": margin,
		"minMarginCents": museMinMarginCents, "stock": item.Stock, "balanceVnd": balance,
		"eligible": eligible, "reason": reason,
	}, nil
}

func museLocalCostCeiling(vnd, vndPerUSD int64, cnyPerUSD float64) (int64, error) {
	if vnd <= 0 || vndPerUSD <= 0 || !(cnyPerUSD > 0 && cnyPerUSD <= 100) {
		return 0, errors.New("invalid supplier conversion")
	}
	return int64(math.Ceil(float64(vnd) / float64(vndPerUSD) * cnyPerUSD * 100)), nil
}

func museActualCost(vnd int64, vndPerUSD float64, cnyPerUSD float64) (int64, int64, error) {
	if vnd <= 0 || !(vndPerUSD > 0 && vndPerUSD <= 100000000) || !(cnyPerUSD > 0 && cnyPerUSD <= 100) {
		return 0, 0, errors.New("invalid supplier conversion")
	}
	micros := int64(math.Round(float64(vnd) / float64(vndPerUSD) * 1000000))
	if micros <= 0 {
		return 0, 0, errors.New("invalid supplier amount")
	}
	return micros, int64(math.Round(float64(vnd) / float64(vndPerUSD) * cnyPerUSD * 100)), nil
}

func (s *Service) muse_supplier(ctx context.Context, p Purchase) error {
	first := p.Attempted == nil
	if first {
		catalog, e := s.MuseSupplier.Products(ctx)
		if e != nil {
			return e
		}
		if e = validateMuseProduct(catalog, *p.Product, p.Ceiling); e != nil {
			return e
		}
		balance, e := s.MuseSupplier.Balance(ctx)
		if e != nil {
			return e
		}
		if balance < p.Ceiling {
			return ErrMuseInsufficientBalance
		}
		p, e = s.start(ctx, "muse_supplier", p)
		if e != nil {
			return e
		}
	}
	if p.Supplier == nil {
		// A previous create may have charged the wallet. History has no client
		// reference, so only an administrator may attach a verified supplier ID.
		if !first {
			_, e := s.Store.DB.Exec(ctx, `UPDATE muse_supplier_orders SET state='unknown',next_check_at=$1,updated_at=$1 WHERE order_id=$2 AND lease_token=$3 AND supplier_order IS NULL`, time.Now().UnixMilli()+60000, p.ID, p.Lease)
			return e
		}
		var created MuseOrder
		var e error
		if strings.HasPrefix(*p.Product, "BOOST_") {
			var request struct {
				Code           string `json:"code"`
				QuantityB      int    `json:"quantityB"`
				IdempotencyKey string `json:"idempotencyKey"`
			}
			if json.Unmarshal([]byte(p.Body), &request) != nil {
				return errors.New("invalid Muse boost request snapshot")
			}
			created, e = s.MuseSupplier.CreateBoost(ctx, *p.Product, request.QuantityB, request.Code, request.IdempotencyKey)
			if e == nil {
				_, e = s.Store.DB.Exec(ctx, `UPDATE muse_supplier_orders SET actual_vnd=$1 WHERE order_id=$2 AND lease_token=$3`, created.TotalPrice, p.ID, p.Lease)
				if e == nil {
					p.VND = &created.TotalPrice
				}
			}
		} else {
			created, e = s.MuseSupplier.Create(ctx, *p.Product, 1)
		}
		if e != nil {
			return e
		}
		if e = s.remember(ctx, "muse_supplier", p, created.OrderID); e != nil {
			return e
		}
		p.Supplier = &created.OrderID
		return s.settleMuse(ctx, p, created)
	}
	result, e := s.MuseSupplier.Order(ctx, *p.Supplier)
	if errors.Is(e, ErrMuseOrderNotFound) {
		return e
	}
	if e != nil {
		return e
	}
	if strings.HasPrefix(*p.Product, "BOOST_") && p.VND != nil {
		result.TotalPrice = *p.VND
	}
	return s.settleMuse(ctx, p, result)
}

func (s *Service) settleMuse(ctx context.Context, p Purchase, result MuseOrder) error {
	expectedQuantity := 1
	if strings.HasPrefix(*p.Product, "BOOST_") {
		var err error
		expectedQuantity, err = museBoostQuantity(*p.Product)
		if err != nil {
			return err
		}
	}
	if p.Supplier == nil || result.OrderID != *p.Supplier || (result.ProductID != "" && result.ProductID != *p.Product) || result.Quantity != expectedQuantity || result.TotalPrice <= 0 || result.TotalPrice > p.Ceiling {
		return errors.New("supplier order identity or amount mismatch")
	}
	if result.Status == "pending" {
		_, e := s.Store.DB.Exec(ctx, `UPDATE muse_supplier_orders SET state='pending',next_check_at=$1,updated_at=$2 WHERE order_id=$3 AND lease_token=$4 AND lease_until>$2`, time.Now().UnixMilli()+30000, time.Now().UnixMilli(), p.ID, p.Lease)
		return e
	}
	if result.Status != "completed" {
		if result.Status == "refunded" || result.Status == "failed" || result.Status == "cancelled" {
			return s.reject(ctx, "muse_supplier", p, "muse_supplier-purchase-rejected", "供应商已确认采购失败或退款，请通过原订单处理售后")
		}
		return errors.New("supplier order status unknown")
	}
	if len(result.Items) != 1 || (result.ItemsCount != 0 && result.ItemsCount != 1) || result.Refunded != 0 {
		return errors.New("supplier purchase quantity or refund mismatch")
	}
	micros, cost, e := museActualCost(result.TotalPrice, *p.VNDPerUSD, p.FX)
	if e != nil {
		return e
	}
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(ctx)
	_, p, e = s.fence(ctx, tx, "muse_supplier", p)
	if e != nil {
		return e
	}
	value := strings.TrimSpace(result.Items[0])
	if !delivery.ValidMuseValue(value) {
		return errors.New("invalid supplier delivery value")
	}
	_, e = tx.Exec(ctx, `UPDATE muse_supplier_orders SET state='purchased',actual_vnd=$1,actual_usd_micros=$2,actual_usd_cents=$3,actual_cost_cents=$4,value=$5,updated_at=$6 WHERE order_id=$7`, result.TotalPrice, micros, (micros+5000)/10000, cost, value, time.Now().UnixMilli(), p.ID)
	if e != nil {
		return e
	}
	return tx.Commit(ctx)
}

func (s *Service) museRecentOrders(ctx context.Context, p Purchase) []map[string]any {
	if s.MuseSupplier == nil || p.State != "unknown" || p.Supplier != nil {
		return nil
	}
	rows, e := s.MuseSupplier.RecentOrders(ctx, 20)
	if e != nil {
		return nil
	}
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		if !identifier.MatchString(row.OrderID) {
			continue
		}
		out = append(out, map[string]any{"orderId": row.OrderID, "productName": row.ProductName, "quantity": row.Quantity, "totalVnd": row.TotalPrice, "status": row.Status})
	}
	return out
}

func (s *Service) attachMuseOrder(ctx context.Context, tx pgx.Tx, p Purchase, id, note, actor string) error {
	if !identifier.MatchString(id) {
		return fault.New(400, "供应商单号无效。")
	}
	o, p, e := s.fence(ctx, tx, "muse_supplier", p)
	if e != nil {
		return e
	}
	if p.State != "creating" && p.State != "unknown" || p.Supplier != nil || p.Value != nil || p.Attempted == nil {
		return orders.Conflict()
	}
	now := time.Now().UnixMilli()
	_, e = tx.Exec(ctx, `UPDATE muse_supplier_orders SET supplier_order=$1,state='unknown',updated_at=$2 WHERE order_id=$3`, id, now, p.ID)
	if e != nil {
		return e
	}
	_, e = orders.Change(ctx, tx, o, o, actor, "muse_supplier-order-attached", "管理员核对并绑定供应商单号："+note)
	return e
}
