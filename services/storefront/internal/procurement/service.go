package procurement

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"gptibo/storefront/internal/auth"
	"gptibo/storefront/internal/catalog"
	"gptibo/storefront/internal/delivery"
	"gptibo/storefront/internal/fault"
	"gptibo/storefront/internal/orders"
	"gptibo/storefront/internal/security"
	"gptibo/storefront/internal/store"
	"gptibo/storefront/internal/worker"
)

type Service struct {
	Store                                   *store.Store
	Auth                                    *auth.Service
	Delivery                                delivery.Service
	AccountSupplier                         *AccountSupplier
	DeliverySupplier                        *DeliverySupplier
	MuseSupplier                            *MuseSupplier
	Canboso                                 *CanbosoSupplier
	CanbosoKeys                             map[string]*CanbosoSupplier
	HahaSMS                                 *HahaSMS
	GmailEnabled, NYEnabled, CanbosoEnabled bool
	MuseEnabled, HahaSMSEnabled             bool
	EmailEnabled, PaymentReady              bool
	CredentialSecret                        string
	GoodsID, MaxCents                       int64
	FX                                      float64
	MuseFX                                  float64
	CanbosoFX                               float64
	cache                                   *supplyCache
}
type Purchase struct {
	ID           string   `json:"order_id"`
	Goods        int64    `json:"goods_id"`
	GoodsName    string   `json:"goods_name"`
	Base         string   `json:"api_base"`
	App          string   `json:"app_id"`
	Ceiling      int64    `json:"max_cost_cents"`
	Instructions string   `json:"instructions"`
	State        string   `json:"state"`
	Supplier     *string  `json:"supplier_order"`
	Cost         *int64   `json:"actual_cost_cents"`
	Cards        *string  `json:"cards"`
	Attempted    *int64   `json:"attempted_at"`
	Lease        *string  `json:"lease_token"`
	Until        int64    `json:"lease_until"`
	Updated      int64    `json:"updated_at"`
	Service      string   `json:"service_id"`
	Fingerprint  string   `json:"credential_hash"`
	Key          string   `json:"request_key"`
	Body         string   `json:"request_body"`
	MaxUSD       int64    `json:"max_usd_cents"`
	FX           float64  `json:"cny_per_usd"`
	USD          *int64   `json:"actual_usd_cents"`
	USDMicros    *int64   `json:"actual_usd_micros"`
	VND          *int64   `json:"actual_vnd"`
	VNDPerUSD    *float64 `json:"vnd_per_usd"`
	Value        *string  `json:"value"`
	Next         int64    `json:"next_check_at"`
	Product      *string  `json:"product_id"`
	Delivery     *string  `json:"delivery"`
	Account      *string  `json:"supplier_account"`
}

// canbosoMappings and mappings remain the fallback for plans that predate the
// catalogue's supplier columns; new plans carry supplier + product + ceiling in
// catalog_plans and never need a code change.
var canbosoMappings = map[string]struct {
	Product string
	Ceiling int64
}{
	// Last-resort values for plans whose catalogue row carries no product, and
	// therefore no supplier_account either: they buy through the default buyer
	// key (CANBOSO_KEY_FILE). Live plans use catalog_plans instead — see
	// migrations 037/038 for the current plus mapping.
	"plus": {"6ae76c35097b807a3e41cd23", 1105},
	// gmail-account is intentionally absent: the current key's Gmail stock is
	// a Vietnam/US new-account product, while the plan is sold as a US 2FA
	// account. Do not map a product that contradicts the storefront copy.
}

// supply is the catalogue row that decides who fulfils a plan and at what cost.
// Account names one buyer key for multi-key channels; "" is the default key.
// DeliveryKind is the format the plan ships in; a plan with a format but no
// supplier is fulfilled by staff, so it never needs a procurement table.
type supply struct {
	Supplier     string
	Product      string
	Ceiling      int64
	Account      string
	DeliveryKind string
}

type supplyCache struct {
	mu     sync.Mutex
	loaded time.Time
	byPlan map[string]supply
}

const supplyTTL = 30 * time.Second

func newSupplyCache() *supplyCache { return &supplyCache{} }

func table(kind string) string {
	if kind == "gmail" {
		return "account_supplier_orders"
	}
	if kind == "delivery_supplier" {
		return "delivery_supplier_orders"
	}
	if kind == "muse_supplier" {
		return "muse_supplier_orders"
	}
	if kind == "canboso" {
		return "canboso_orders"
	}
	if kind == "haha_sms" {
		return "haha_sms_orders"
	}
	panic("invalid procurement kind")
}
func find(ctx context.Context, q orders.Query, kind, id string) (Purchase, error) {
	var p Purchase
	var b []byte
	e := q.QueryRow(ctx, `SELECT to_jsonb(p) FROM `+table(kind)+` p WHERE order_id=$1`, id).Scan(&b)
	if e == nil {
		e = json.Unmarshal(b, &p)
	}
	return p, e
}

// Kind is the legacy plan→channel switch, kept for plans without a supplier row.
func Kind(plan string) string {
	if plan == "gmail-account" {
		return "gmail"
	}
	if _, ok := mappings[plan]; ok {
		return "delivery_supplier"
	}
	return ""
}

// pickKind prefers the catalogue row but only when that channel is configured;
// an unconfigured channel must never capture a plan from its legacy mapping.
func pickKind(sp supply, legacy string, canboso, delivery, muse, account bool) string {
	switch sp.Supplier {
	case "canboso":
		if canboso {
			return "canboso"
		}
	case "delivery_supplier":
		if delivery {
			return "delivery_supplier"
		}
	case "muse_supplier":
		if muse {
			return "muse_supplier"
		}
	case "gmail":
		if account {
			return "gmail"
		}
	}
	return legacy
}

// resolveKind adds the staff-delivered case: a catalogue row that declares a
// delivery format but names no supplier is fulfilled by hand, so it is
// purchasable whenever the email channel is on. A row that names a supplier
// belongs to that channel even when it is currently unconfigured — it must
// never silently fall back to manual delivery.
func resolveKind(sp supply, legacy string, canboso, delivery, muse, account bool) string {
	// Inventory owns the plan even when encryption/stock is not ready. Falling
	// back to a supplier or staff delivery would bypass the reservation ledger.
	if sp.Supplier == "inventory" {
		return "inventory"
	}
	// SMS stays owned by its channel even before the deployment configures a
	// key, so an unconfigured channel hides the plan instead of falling back.
	if sp.Supplier == "haha_sms" {
		return "haha_sms"
	}
	if kind := pickKind(sp, legacy, canboso, delivery, muse, account); kind != "" || sp.Supplier != "" || sp.DeliveryKind == "" {
		return kind
	}
	return "manual"
}

// Prepare initialises the catalogue cache; call once while constructing.
func (s *Service) Prepare() { s.cache = newSupplyCache() }

// CanbosoClient resolves a plan's buyer key by account name. The unnamed
// account ("") is the CANBOSO_KEY_FILE default; named accounts come from
// CANBOSO_KEY_FILES, so several bots can be online at the same time.
func (s *Service) CanbosoClient(account string) *CanbosoSupplier {
	if account == "" {
		return s.Canboso
	}
	return s.CanbosoKeys[account]
}

func (s *Service) canbosoReady() bool {
	if s.Canboso != nil {
		return true
	}
	for _, c := range s.CanbosoKeys {
		if c != nil {
			return true
		}
	}
	return false
}

// CanbosoHash reports whether a frozen credential hash belongs to any configured
// buyer key. A plan may move between accounts without stranding its orders.
func (s *Service) CanbosoHash(hash string) bool {
	if s.Canboso != nil && hash == security.Hash(s.Canboso.Key) {
		return true
	}
	for _, c := range s.CanbosoKeys {
		if c != nil && hash == security.Hash(c.Key) {
			return true
		}
	}
	return false
}

func (p Purchase) account() string {
	if p.Account == nil {
		return ""
	}
	return *p.Account
}

func (s *Service) supplies(ctx context.Context) (map[string]supply, error) {
	if s.Store == nil {
		return map[string]supply{}, errors.New("no store")
	}
	c := s.cache
	if c == nil {
		// Uninitialised service (tests): read through without caching.
		return s.loadSupplies(ctx)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.byPlan != nil && time.Since(c.loaded) < supplyTTL {
		return c.byPlan, nil
	}
	out, e := s.loadSupplies(ctx)
	if e != nil {
		return nil, e
	}
	c.byPlan, c.loaded = out, time.Now()
	return out, nil
}

func (s *Service) loadSupplies(ctx context.Context) (map[string]supply, error) {
	rows, e := s.Store.DB.Query(ctx, `SELECT id,supplier,supplier_product,COALESCE(supplier_ceiling_cents,0),supplier_account,delivery_kind FROM catalog_plans`)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := map[string]supply{}
	for rows.Next() {
		var id string
		var sp supply
		if e = rows.Scan(&id, &sp.Supplier, &sp.Product, &sp.Ceiling, &sp.Account, &sp.DeliveryKind); e != nil {
			return nil, e
		}
		out[id] = sp
	}
	if e = rows.Err(); e != nil {
		return nil, e
	}
	return out, nil
}

func (s *Service) supplyOf(ctx context.Context, plan string) supply {
	if m, e := s.supplies(ctx); e == nil {
		return m[plan]
	}
	return supply{}
}

// kind resolves a plan against the catalogue and the channels actually configured.
func (s *Service) kind(ctx context.Context, plan string) string {
	return resolveKind(s.supplyOf(ctx, plan), Kind(plan), s.canbosoReady(), s.DeliverySupplier != nil, s.MuseSupplier != nil, s.AccountSupplier != nil)
}

// Supports reports whether automatic procurement owns the plan at all. The
// catalogue lookup is cached for supplyTTL, so callers do not need a context.
func (s *Service) Supports(plan string) bool {
	return s.kind(context.Background(), plan) != ""
}

func (s *Service) Enabled(plan string) bool {
	if !s.enabledKind(s.kind(context.Background(), plan)) {
		return false
	}
	if s.kind(context.Background(), plan) == "inventory" {
		return s.enabledInventory(context.Background(), plan)
	}
	return true
}

// kindOf prefers the snapshot taken at order creation so a later catalogue edit
// can never move an existing order to a different procurement table.
func (s *Service) kindOf(o orders.Order) string {
	if o.ProcurementKind != "" {
		return o.ProcurementKind
	}
	return s.kind(context.Background(), o.Plan)
}

func (s *Service) enabledKind(kind string) bool {
	if !s.EmailEnabled || !s.PaymentReady || s.Delivery.Sender == nil {
		return false
	}
	switch kind {
	case "gmail":
		return s.GmailEnabled && s.AccountSupplier != nil && s.GoodsID > 0 && s.MaxCents > 0
	case "delivery_supplier":
		return s.NYEnabled && s.DeliverySupplier != nil && s.FX > 0 && s.FX <= 100
	case "muse_supplier":
		return s.MuseEnabled && s.MuseSupplier != nil && s.MuseFX > 0 && s.MuseFX <= 100
	case "canboso":
		return s.CanbosoEnabled && s.canbosoReady() && s.CanbosoFX > 0 && s.CanbosoFX <= 100
	case "haha_sms":
		return s.HahaSMSEnabled && s.HahaSMS != nil && s.HahaSMS.CostCents > 0
	case "inventory":
		return s.inventoryConfigured()
	case "manual":
		// Staff paste the link or code in the workspace; the common gates above
		// already cover payment and mail, so no upstream channel is required.
		return true
	}
	return false
}

// supplierQuote is the product id, supplier-specific ceiling and buyer-key
// account for a plan, preferring the catalogue row and falling back to legacy
// constant maps.
func (s *Service) supplierQuote(ctx context.Context, plan, kind string) (string, int64, string) {
	sp := s.supplyOf(ctx, plan)
	if sp.Product != "" && sp.Ceiling > 0 {
		return sp.Product, sp.Ceiling, sp.Account
	}
	switch kind {
	case "delivery_supplier":
		m := mappings[plan]
		return m.ID, m.Ceiling, ""
	case "canboso":
		m := canbosoMappings[plan]
		return m.Product, m.Ceiling, ""
	}
	return "", 0, ""
}

type quoteResult struct {
	Goods     Goods
	Product   string
	VNDPerUSD float64
}

func (s *Service) quote(ctx context.Context, plan string, sale int64, cost *int64) (quoteResult, error) {
	kind := s.kind(ctx, plan)
	if !s.enabledKind(kind) {
		return quoteResult{}, fault.New(409, "自动发货暂未开放。")
	}
	// This runs inside the order-creation transaction, holding advisory locks and
	// row shares. A slow supplier must not hold them for the supplier client's own
	// timeout, so the upstream leg is capped well below that.
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	product, supplierCeiling, account := s.supplierQuote(ctx, plan, kind)
	ceiling := s.MaxCents
	switch kind {
	case "delivery_supplier":
		ceiling = int64(math.Ceil(float64(supplierCeiling) * s.FX))
	case "canboso":
		ceiling = int64(math.Ceil(float64(supplierCeiling) * s.CanbosoFX))
	case "haha_sms":
		// The SMS plan's ceiling is already denominated in CNY cents per code.
		ceiling = supplierCeiling
	}
	if kind != "muse_supplier" && kind != "haha_sms" && (ceiling >= sale || (cost != nil && (ceiling >= *cost || *cost > sale))) {
		return quoteResult{}, fault.New(409, "采购成本与售价配置不匹配。")
	}
	switch kind {
	case "haha_sms":
		if product == "" || ceiling <= 0 {
			return quoteResult{}, fault.New(409, "该商品未配置接码渠道，请联系管理员。")
		}
		if s.HahaSMS == nil || s.HahaSMS.CostCents <= 0 || s.HahaSMS.CostCents > ceiling || s.HahaSMS.CostCents >= sale || (cost != nil && s.HahaSMS.CostCents > *cost) {
			return quoteResult{}, fault.New(409, "采购成本与售价配置不匹配。")
		}
		balance, e := s.HahaSMS.Balance(ctx)
		if e != nil {
			return quoteResult{}, hahaFault(e)
		}
		if balance.Available <= 0 {
			return quoteResult{}, fault.New(409, "接码次数不足，请稍后再试。")
		}
		return quoteResult{}, nil
	case "gmail":
		g, e := s.AccountSupplier.Goods(ctx, s.GoodsID)
		if e == nil {
			e = validateGoods(g, ceiling)
		}
		return quoteResult{Goods: g}, e
	case "canboso":
		client := s.CanbosoClient(account)
		if client == nil {
			return quoteResult{}, fault.New(409, "该商品的供货账户未配置，请联系管理员。")
		}
		products, e := client.Products(ctx)
		if e == nil {
			e = validateCanboso(products, product, supplierCeiling)
		}
		return quoteResult{}, e
	case "muse_supplier":
		upstream, e := s.MuseSupplier.ResolveProduct(product)
		if e != nil {
			return quoteResult{}, e
		}
		catalog, e := s.MuseSupplier.Products(ctx)
		if e != nil {
			return quoteResult{}, e
		}
		if e = validateMuseProduct(catalog, upstream, supplierCeiling); e != nil {
			return quoteResult{}, e
		}
		item, e := findMuseProduct(catalog, upstream)
		if e != nil {
			return quoteResult{}, e
		}
		localCost, e := museLocalCostCeiling(item.Price, catalog.VNDPerUSD, s.MuseFX)
		if e != nil {
			return quoteResult{}, e
		}
		if localCost+museMinMarginCents > sale || (cost != nil && (localCost >= *cost || *cost > sale)) {
			return quoteResult{}, fault.New(409, "采购成本与售价配置不匹配。")
		}
		return quoteResult{Product: upstream, VNDPerUSD: float64(catalog.VNDPerUSD)}, nil
	default:
		products, e := s.DeliverySupplier.Products(ctx)
		if e == nil {
			e = validateNY(products, product, supplierCeiling)
		}
		return quoteResult{}, e
	}
}

// quoteError turns a supplier quote that cannot be bought right now into a
// client-facing conflict. Upstream SKUs disappear without notice (a delisted
// service is not an outage), so checkout must not answer with an upstream
// failure that reads as "the shop is broken".
func quoteError(e error) error {
	switch {
	case e == nil:
		return nil
	case errors.Is(e, ErrOutOfStock):
		return fault.New(409, "商品暂时缺货，请稍后再试。")
	case errors.Is(e, ErrPriceChanged):
		return fault.New(409, "商品价格已调整，暂停接单，请联系客服。")
	}
	return e
}
func (s *Service) Snapshot(ctx context.Context, tx pgx.Tx, o orders.Order, in orders.CreateInput) error {
	// The order already snapshots the catalogue supplier. Prefer it so a cold
	// supply cache cannot consume another pooled connection while this checkout
	// transaction is open (which can deadlock under concurrent checkouts).
	kind := o.ProcurementKind
	if kind == "" {
		kind = s.kind(ctx, o.Plan)
	}
	if strings.HasPrefix(o.Plan, "muse-boost-") && !validMuseInviteCode(in.InviteCode) {
		return fault.New(400, "请填写本人 Muse 账户的 6 位邀请码，仅包含字母和数字。")
	}
	if kind == "inventory" {
		if !s.inventoryConfigured() {
			return fault.New(503, "库存资料加密服务未配置。")
		}
		return s.reserveInventory(ctx, tx, o)
	}
	// Staff-delivered plans keep no upstream row; the workspace saves the link
	// or code after payment, exactly like a manually sent redemption mail.
	if kind == "manual" {
		return nil
	}
	supplyCost, e := orders.SupplyCost(ctx, tx, o.ID)
	if e != nil {
		return e
	}
	quoted, e := s.quote(ctx, o.Plan, o.Price, supplyCost)
	if e = quoteError(e); e != nil {
		return e
	}
	g := quoted.Goods
	var instructions, supplier, product, account string
	var usdCeiling int64
	if e = tx.QueryRow(ctx, `SELECT delivery_instructions,supplier,supplier_product,COALESCE(supplier_ceiling_cents,0),supplier_account FROM catalog_plans WHERE id=$1`, o.Plan).Scan(&instructions, &supplier, &product, &usdCeiling, &account); e != nil {
		return e
	}
	if product == "" || usdCeiling <= 0 {
		product, usdCeiling, account = s.supplierQuote(ctx, o.Plan, kind)
	}
	if product == "" || usdCeiling <= 0 {
		return fault.New(409, "该商品未配置供货渠道，请联系管理员。")
	}
	switch kind {
	case "gmail":
		_, e = tx.Exec(ctx, `INSERT INTO account_supplier_orders(order_id,goods_id,goods_name,api_base,app_id,max_cost_cents,instructions,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, o.ID, g.ID, g.Name, s.AccountSupplier.Base, s.AccountSupplier.App, s.MaxCents, instructions, time.Now().UnixMilli())
	case "canboso":
		client := s.CanbosoClient(account)
		if client == nil {
			return fault.New(409, "该商品的供货账户未配置，请联系管理员。")
		}
		// The buyer key travels in the header; the stored body must not carry it.
		body := raw(map[string]any{"product_id": product, "quantity": 1})
		_, e = tx.Exec(ctx, `INSERT INTO canboso_orders(order_id,product_id,credential_hash,request_key,request_body,max_usd_cents,cny_per_usd,instructions,updated_at,supplier_account) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, o.ID, product, security.Hash(client.Key), "cbx_"+o.ID, body, usdCeiling, s.CanbosoFX, instructions, time.Now().UnixMilli(), account)
	case "haha_sms":
		if s.HahaSMS == nil {
			return fault.New(503, "接码服务暂未配置。")
		}
		_, e = tx.Exec(ctx, `INSERT INTO haha_sms_orders(order_id,credential_hash,api_base,cost_cents,state,updated_at) VALUES($1,$2,$3,$4,'prepared',$5)`, o.ID, security.Hash(s.HahaSMS.Key), s.HahaSMS.Base, s.HahaSMS.CostCents, time.Now().UnixMilli())
	case "muse_supplier":
		if quoted.Product == "" || quoted.VNDPerUSD <= 0 {
			return fault.New(503, "供应商商品或汇率暂不可用。")
		}
		var body string
		if strings.HasPrefix(quoted.Product, "BOOST_") {
			quantity, err := museBoostQuantity(quoted.Product)
			if err != nil {
				return err
			}
			body = raw(map[string]any{"code": in.InviteCode, "quantityB": quantity, "idempotencyKey": "pakai-boost-" + o.ID})
		} else {
			body = raw(map[string]any{"product_id": quoted.Product, "quantity": 1})
		}
		_, e = tx.Exec(ctx, `INSERT INTO muse_supplier_orders(order_id,product_id,credential_hash,api_base,request_key,request_body,max_vnd,cny_per_usd,vnd_per_usd,instructions,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, o.ID, quoted.Product, security.Hash(s.MuseSupplier.Key), s.MuseSupplier.Base, "ms_"+o.ID, body, usdCeiling, s.MuseFX, quoted.VNDPerUSD, instructions, time.Now().UnixMilli())
	default:
		// Only the two documented fields: upstreams reject unknown parameters.
		body := raw(map[string]any{"service_id": product, "quantity": 1})
		_, e = tx.Exec(ctx, `INSERT INTO delivery_supplier_orders(order_id,service_id,credential_hash,request_key,request_body,max_usd_cents,cny_per_usd,instructions,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, o.ID, product, security.Hash(s.DeliverySupplier.Key), "ymx_"+o.ID, body, usdCeiling, s.FX, instructions, time.Now().UnixMilli())
	}
	return e
}
func (s *Service) Availability(ctx context.Context, plans []catalog.Plan) []catalog.Plan {
	m, e := s.supplies(ctx)
	if e != nil {
		m = map[string]supply{}
	}
	canboso, delivery, muse, account := s.canbosoReady(), s.DeliverySupplier != nil, s.MuseSupplier != nil, s.AccountSupplier != nil
	for i := range plans {
		p := &plans[i]
		kind := resolveKind(m[p.ID], Kind(p.ID), canboso, delivery, muse, account)
		if kind == "" {
			continue
		}
		if kind == "inventory" {
			if !s.enabledInventory(ctx, p.ID) {
				p.Enabled = 0
			}
		} else if !s.enabledKind(kind) {
			p.Enabled = 0
		}
	}
	return plans
}
func eligible(o orders.Order) bool {
	return o.Mode == "live" && o.Test == 0 && o.Payment == "paid" && o.Hold == 0 && o.Refunded == 0 && o.Blocked == 0 && (o.Status == "session" || o.Status == "processing")
}
func (s *Service) account(kind string, p Purchase) error {
	if kind == "gmail" {
		if s.AccountSupplier != nil && p.Base == s.AccountSupplier.Base && p.App == s.AccountSupplier.App {
			return nil
		}
	} else if kind == "canboso" {
		if s.CanbosoHash(p.Fingerprint) {
			return nil
		}
	} else if kind == "delivery_supplier" && s.DeliverySupplier != nil && p.Fingerprint == security.Hash(s.DeliverySupplier.Key) {
		return nil
	} else if kind == "muse_supplier" && s.MuseSupplier != nil && p.Base == s.MuseSupplier.Base && p.Fingerprint == security.Hash(s.MuseSupplier.Key) {
		return nil
	} else if kind == "haha_sms" && s.HahaSMS != nil && p.Fingerprint == security.Hash(s.HahaSMS.Key) {
		return nil
	}
	return fault.New(409, "采购账户已变化，请恢复原供应商凭据后核对。")
}
func (s *Service) fence(ctx context.Context, tx pgx.Tx, kind string, p Purchase) (orders.Order, Purchase, error) {
	o, e := orders.Get(ctx, tx, p.ID, nil, true)
	if e != nil {
		return o, p, e
	}
	fresh, e := find(ctx, tx, kind, p.ID)
	if e != nil {
		return o, p, e
	}
	if !eligible(o) || p.Lease == nil || fresh.Lease == nil || *p.Lease != *fresh.Lease || fresh.Until <= time.Now().UnixMilli() {
		return o, p, orders.Conflict()
	}
	return o, fresh, nil
}
func (s *Service) Fulfill(ctx context.Context, id string) error {
	o, e := orders.Get(ctx, s.Store.DB, id, nil, false)
	if e != nil {
		return e
	}
	if o.ProcurementKind == "inventory" {
		return s.FulfillInventory(ctx, id)
	}
	kind := o.ProcurementKind
	if kind == "" {
		kind = s.kind(ctx, o.Plan)
	}
	if kind == "haha_sms" {
		return s.hahaSync(ctx, id)
	}
	if kind == "" || kind == "manual" {
		return nil
	}
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(ctx)
	o, e = orders.Get(ctx, tx, id, nil, true)
	if e != nil {
		return e
	}
	p, e := find(ctx, tx, kind, id)
	if e == pgx.ErrNoRows {
		return nil
	}
	if e != nil {
		return e
	}
	if !eligible(o) || p.State == "rejected" || p.Next > time.Now().UnixMilli() {
		return nil
	}
	if p.Attempted == nil && !s.Enabled(o.Plan) {
		return nil
	}
	if e = s.account(kind, p); e != nil {
		return e
	}
	now, lease := time.Now().UnixMilli(), security.ID()
	tag, e := tx.Exec(ctx, `UPDATE `+table(kind)+` SET lease_token=$1,lease_until=$2,updated_at=$3 WHERE order_id=$4 AND lease_until<=$3`, lease, now+120000, now, id)
	if e != nil {
		return e
	}
	if tag.RowsAffected() != 1 {
		return nil
	}
	if e = tx.Commit(ctx); e != nil {
		return e
	}
	p.Lease = &lease
	p.Until = now + 120000
	var runError error
	defer func() {
		c, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if runError != nil {
			extra := ""
			if kind == "delivery_supplier" || kind == "canboso" || kind == "muse_supplier" {
				extra = ",next_check_at=$3+60000"
			}
			_, _ = s.Store.DB.Exec(c, `UPDATE `+table(kind)+` SET state=CASE WHEN state='creating' THEN 'unknown' ELSE state END,updated_at=$3`+extra+` WHERE order_id=$1 AND lease_token=$2`, id, lease, time.Now().UnixMilli())
		}
		_, _ = s.Store.DB.Exec(c, `UPDATE `+table(kind)+` SET lease_until=0 WHERE order_id=$1 AND lease_token=$2`, id, lease)
	}()
	if p.State != "purchased" {
		switch kind {
		case "gmail":
			runError = s.gmail(ctx, p)
		case "canboso":
			runError = s.canboso(ctx, p)
		case "muse_supplier":
			runError = s.muse_supplier(ctx, p)
		default:
			runError = s.delivery_supplier(ctx, p)
		}
		if runError != nil {
			return runError
		}
	}
	p, e = find(ctx, s.Store.DB, kind, id)
	if e != nil {
		return e
	}
	if p.State == "purchased" {
		runError = s.prepareDelivery(ctx, kind, p)
		return runError
	}
	return nil
}
func (s *Service) start(ctx context.Context, kind string, p Purchase) (Purchase, error) {
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return p, e
	}
	defer tx.Rollback(ctx)
	o, p, e := s.fence(ctx, tx, kind, p)
	if e != nil {
		return p, e
	}
	if p.Attempted != nil {
		return p, orders.Conflict()
	}
	now := time.Now().UnixMilli()
	extra := ""
	if kind == "delivery_supplier" && p.Key == "ymx/"+p.ID && p.Supplier == nil {
		extra = ",request_key='ymx_'||order_id"
		p.Key = "ymx_" + p.ID
	}
	_, e = tx.Exec(ctx, `UPDATE `+table(kind)+` SET state='creating',attempted_at=$1,updated_at=$1`+extra+` WHERE order_id=$2`, now, p.ID)
	if e != nil {
		return p, e
	}
	next := o
	next.Status = "processing"
	if next.Started == nil {
		next.Started = &now
	}
	if _, e = orders.Change(ctx, tx, o, next, "system", kind+"-purchase-start", "付款已确认，开始自动采购"); e != nil {
		return p, e
	}
	p.Attempted = &now
	p.State = "creating"
	return p, tx.Commit(ctx)
}
func (s *Service) reject(ctx context.Context, kind string, p Purchase, action, note string) error {
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(ctx)
	o, p, e := s.fence(ctx, tx, kind, p)
	if e != nil {
		return e
	}
	if _, e = tx.Exec(ctx, `UPDATE `+table(kind)+` SET state='rejected',updated_at=$1 WHERE order_id=$2`, time.Now().UnixMilli(), p.ID); e != nil {
		return e
	}
	next := o
	next.Status = "failed"
	if _, e = orders.Change(ctx, tx, o, next, "system", action, note); e != nil {
		return e
	}
	return tx.Commit(ctx)
}
func (s *Service) remember(ctx context.Context, kind string, p Purchase, id string) error {
	if !identifier.MatchString(id) {
		return errors.New("invalid supplier order identity")
	}
	tag, e := s.Store.DB.Exec(ctx, `UPDATE `+table(kind)+` SET supplier_order=$1 WHERE order_id=$2 AND lease_token=$3 AND lease_until>$4 AND (supplier_order IS NULL OR supplier_order=$1)`, id, p.ID, p.Lease, time.Now().UnixMilli())
	if e == nil && tag.RowsAffected() != 1 {
		return orders.Conflict()
	}
	return e
}
func (s *Service) prepareDelivery(ctx context.Context, kind string, p Purchase) error {
	if s.Delivery.Sender == nil {
		return nil
	}
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(ctx)
	o, p, e := s.fence(ctx, tx, kind, p)
	if e != nil {
		return e
	}
	if p.State != "purchased" {
		return orders.Conflict()
	}
	var exists bool
	if e = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM email_deliveries WHERE order_id=$1)`, p.ID).Scan(&exists); e != nil {
		return e
	}
	if !exists {
		value := ""
		if kind == "gmail" {
			if p.Cards == nil {
				return errors.New("missing verified cards")
			}
			var cards []Card
			if e = json.Unmarshal([]byte(*p.Cards), &cards); e != nil || len(cards) != 1 || cards[0].Password == nil {
				return errors.New("invalid verified cards")
			}
			value = cards[0].Number
			if *cards[0].Password != "" {
				value += "\n密码：" + *cards[0].Password
			}
		} else {
			if p.Value == nil {
				return errors.New("missing verified delivery")
			}
			value = *p.Value
		}
		if e = s.Delivery.SaveDraft(ctx, tx, o, value, p.Instructions); e != nil {
			return e
		}
		next := o
		next.Status = "processing"
		if _, e = orders.Change(ctx, tx, o, next, "system", kind+"-delivered", "采购已核验，准备邮件发货"); e != nil {
			return e
		}
		// One verified upstream purchase consumes one unit of the plan's advertised
		// stock. The email_deliveries guard above keeps a replayed settle from
		// counting the same order twice; a manual restock resets the number.
		if _, e = tx.Exec(ctx, `UPDATE catalog_plans SET stock=stock-1 WHERE id=$1 AND stock>0`, o.Plan); e != nil {
			return e
		}
	}
	if e = tx.Commit(ctx); e != nil {
		return e
	}
	return s.Delivery.SendSaved(ctx, p.ID)
}
func (s *Service) Reconcile(ctx context.Context) error {
	var first error
	if s.inventoryConfigured() {
		first = s.ReconcileInventory(ctx)
	}
	if s.HahaSMS != nil {
		if e := s.ReconcileHahaSMS(ctx); e != nil && first == nil {
			first = e
		}
	}
	for _, kind := range []string{"gmail", "delivery_supplier", "muse_supplier", "canboso"} {
		if (kind == "gmail" && s.AccountSupplier == nil) || (kind == "delivery_supplier" && s.DeliverySupplier == nil) || (kind == "muse_supplier" && s.MuseSupplier == nil) || (kind == "canboso" && !s.canbosoReady()) {
			continue
		}
		extra, limit := "", "10"
		if kind == "delivery_supplier" || kind == "canboso" || kind == "muse_supplier" {
			extra = " AND p.next_check_at<=$1"
		}
		if kind == "muse_supplier" {
			// Without an upstream idempotency key, a lost create response cannot
			// be replayed safely. Only rows with a known supplier ID are polled.
			extra += " AND (p.attempted_at IS NULL OR p.supplier_order IS NOT NULL)"
		}
		if kind == "canboso" {
			// History plus an idempotent recovery replay must stay below the
			// supplier's per-key request limit during a pending burst.
			limit = "4"
		}
		rows, e := orders.Rows(ctx, s.Store.DB, `SELECT p.order_id FROM `+table(kind)+` p JOIN orders o ON o.id=p.order_id WHERE p.state<>'rejected' AND p.lease_until<=$1`+extra+` AND o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.refund_hold=0 AND o.refunded_cents=0 AND o.redemption_blocked=0 AND o.status IN('session','processing') ORDER BY p.updated_at LIMIT `+limit, time.Now().UnixMilli())
		if e != nil {
			return e
		}
		ids := make([]string, 0, len(rows))
		for _, r := range rows {
			ids = append(ids, r["order_id"].(string))
		}
		err := worker.Each(ctx, ids, func(ctx context.Context, id string) error {
			e := s.Fulfill(ctx, id)
			if e != nil {
				_, _ = s.Store.DB.Exec(ctx, `UPDATE `+table(kind)+` SET updated_at=$1 WHERE order_id=$2 AND lease_until<=$1`, time.Now().UnixMilli(), id)
			}
			return e
		})
		if first == nil {
			first = err
		}
	}
	return first
}
