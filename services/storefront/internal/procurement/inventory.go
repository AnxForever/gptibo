package procurement

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"gptibo/storefront/internal/fault"
	"gptibo/storefront/internal/orders"
	"gptibo/storefront/internal/security"
)

type InventoryItem struct {
	ID        string  `json:"id"`
	Plan      string  `json:"plan"`
	State     string  `json:"state"`
	OrderID   *string `json:"order_id"`
	CreatedAt int64   `json:"created_at"`
	UpdatedAt int64   `json:"updated_at"`
	Version   int64   `json:"version"`
}

type InventoryCounts struct {
	Plan        string `json:"plan"`
	Available   int64  `json:"available"`
	Reserved    int64  `json:"reserved"`
	Allocated   int64  `json:"allocated"`
	Delivered   int64  `json:"delivered"`
	Quarantined int64  `json:"quarantined"`
}

func (s *Service) inventoryConfigured() bool {
	_, err := s.inventoryCipher()
	return err == nil
}

func (s *Service) inventoryAvailable(ctx context.Context, plan string) (int64, error) {
	if !s.inventoryConfigured() || s.Store == nil {
		return 0, nil
	}
	var available int64
	err := s.Store.DB.QueryRow(ctx, `SELECT count(*) FROM inventory_items WHERE plan=$1 AND state='available'`, plan).Scan(&available)
	return available, err
}

func (s *Service) enabledInventory(ctx context.Context, plan string) bool {
	if !s.enabledKind(s.kind(ctx, plan)) {
		return false
	}
	if s.kind(ctx, plan) != "inventory" {
		return true
	}
	available, err := s.inventoryAvailable(ctx, plan)
	if err != nil || available == 0 {
		return false
	}
	var stock int64
	return s.Store.DB.QueryRow(ctx, `SELECT stock FROM catalog_plans WHERE id=$1 AND enabled`, plan).Scan(&stock) == nil && stock > 0
}

// reserveInventory runs in the same transaction as order creation. The catalog
// row and item are locked; SKIP LOCKED lets concurrent checkouts choose another
// item without blocking. Any failure rolls back both the binding and stock.
func (s *Service) reserveInventory(ctx context.Context, tx pgx.Tx, o orders.Order) error {
	var stock int64
	if err := tx.QueryRow(ctx, `SELECT stock FROM catalog_plans WHERE id=$1 FOR UPDATE`, o.Plan).Scan(&stock); err != nil {
		return err
	}
	if stock <= 0 {
		return fault.New(409, "商品暂时缺货，请稍后再来。")
	}
	var itemID string
	now := time.Now().UnixMilli()
	err := tx.QueryRow(ctx, `UPDATE inventory_items SET state='reserved',order_id=$1,updated_at=$3,version=version+1
		WHERE id=(SELECT id FROM inventory_items WHERE plan=$2 AND state='available' ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id`, o.ID, o.Plan, now).Scan(&itemID)
	if errors.Is(err, pgx.ErrNoRows) {
		return fault.New(409, "商品暂时缺货，请稍后再来。")
	}
	if err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE catalog_plans SET stock=stock-1,version=version+1,updated_at=now() WHERE id=$1 AND stock>0`, o.Plan); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE orders SET cost_cents=(SELECT default_cost_cents FROM catalog_plans WHERE id=orders.plan) WHERE id=$1`, o.ID)
	return err
}

func (s *Service) FulfillInventory(ctx context.Context, id string) error {
	tx, err := s.Store.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	o, err := orders.Get(ctx, tx, id, nil, true)
	if err != nil {
		return err
	}
	if o.ProcurementKind != "inventory" {
		return nil
	}
	var item InventoryItem
	var ciphertext []byte
	err = tx.QueryRow(ctx, `SELECT id,plan,state,order_id,created_at,updated_at,version,credential_ciphertext FROM inventory_items WHERE order_id=$1 FOR UPDATE`, id).Scan(&item.ID, &item.Plan, &item.State, &item.OrderID, &item.CreatedAt, &item.UpdatedAt, &item.Version, &ciphertext)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if item.Plan != o.Plan {
		return orders.Conflict()
	}
	if item.State == "delivered" {
		return tx.Commit(ctx)
	}
	var sent bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM email_deliveries WHERE order_id=$1 AND status='sent')`, id).Scan(&sent); err != nil {
		return err
	}
	if sent {
		if item.State == "allocated" {
			_, err = tx.Exec(ctx, `UPDATE inventory_items SET state='delivered',updated_at=$1,version=version+1 WHERE id=$2`, time.Now().UnixMilli(), item.ID)
			if err != nil {
				return err
			}
		}
		return tx.Commit(ctx)
	}
	if !eligible(o) {
		return nil
	}
	if item.State != "reserved" && item.State != "allocated" {
		return orders.Conflict()
	}
	value, err := s.decryptInventoryValue(ciphertext, item.ID)
	if err != nil {
		if _, e := tx.Exec(ctx, `UPDATE inventory_items SET state='quarantined',updated_at=$1,version=version+1 WHERE id=$2`, time.Now().UnixMilli(), item.ID); e != nil {
			return e
		}
		if e := tx.Commit(ctx); e != nil {
			return e
		}
		return err
	}
	var draft bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM email_deliveries WHERE order_id=$1)`, id).Scan(&draft); err != nil {
		return err
	}
	if !draft {
		var instructions string
		if err = tx.QueryRow(ctx, `SELECT delivery_instructions FROM catalog_plans WHERE id=$1`, o.Plan).Scan(&instructions); err != nil {
			return err
		}
		next := o
		next.Status = "processing"
		if next.Started == nil {
			now := time.Now().UnixMilli()
			next.Started = &now
		}
		if _, err = orders.Change(ctx, tx, o, next, "system", "inventory-allocate", "库存已锁定，准备自动交付"); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `UPDATE inventory_items SET state='allocated',updated_at=$1,version=version+1 WHERE id=$2`, time.Now().UnixMilli(), item.ID); err != nil {
			return err
		}
		if err = s.Delivery.SaveDraft(ctx, tx, next, value, instructions); err != nil {
			return err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	if err = s.Delivery.SendSaved(ctx, id); err != nil {
		return err
	}
	// A concurrent retry may observe an active send lease and return without
	// sending. Only a durably sent draft may advance the inventory item.
	_, err = s.Store.DB.Exec(ctx, `UPDATE inventory_items SET state='delivered',updated_at=$1,version=version+1 WHERE id=$2 AND state='allocated' AND EXISTS(SELECT 1 FROM email_deliveries d WHERE d.order_id=$3 AND d.status='sent')`, time.Now().UnixMilli(), item.ID, id)
	return err
}

type InventoryImport struct {
	Plan   string   `json:"plan"`
	Values []string `json:"values"`
	Note   string   `json:"note"`
}

type InventoryAction struct {
	Action  string `json:"action"`
	Version *int64 `json:"version"`
	Note    string `json:"note"`
}

func inventoryNote(note string) (string, error) {
	note = strings.TrimSpace(note)
	if utf8.RuneCountInString(note) > 500 {
		return "", fault.New(400, "核查说明过长。")
	}
	return note, nil
}

func (s *Service) ImportInventory(ctx context.Context, token string, in InventoryImport) (int64, error) {
	if len(in.Values) < 1 || len(in.Values) > maxInventoryValues {
		return 0, fault.New(400, "每次请导入 1–50 条库存资料。")
	}
	note, err := inventoryNote(in.Note)
	if err != nil {
		return 0, err
	}
	type entry struct{ value, fingerprint string }
	entries := make([]entry, 0, len(in.Values))
	for _, raw := range in.Values {
		value, err := normalizeInventoryValue(raw)
		if err != nil {
			return 0, fault.New(400, "库存资料需为有效的 UTF-8 文本，不超过 8KB，且不能包含特殊控制字符。")
		}
		entries = append(entries, entry{value, inventoryFingerprint(value)})
	}
	tx, err := s.Store.DB.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	actor, err := s.Auth.Require(ctx, tx, "admin", token)
	if err != nil {
		return 0, err
	}
	var supplier string
	if err = tx.QueryRow(ctx, `SELECT supplier FROM catalog_plans WHERE id=$1 FOR SHARE`, in.Plan).Scan(&supplier); err != nil {
		return 0, err
	}
	if supplier != "inventory" {
		return 0, fault.New(400, "该套餐不是本地库存商品。")
	}
	var imported int64
	now := time.Now().UnixMilli()
	for _, e := range entries {
		id := s.inventoryID()
		ciphertext, err := s.encryptInventoryValue(e.value, id)
		if err != nil {
			return 0, err
		}
		tag, err := tx.Exec(ctx, `INSERT INTO inventory_items(id,plan,credential_ciphertext,credential_fingerprint,state,created_at,updated_at) VALUES($1,$2,$3,$4,'available',$5,$5) ON CONFLICT(credential_fingerprint) DO NOTHING`, id, in.Plan, ciphertext, e.fingerprint, now)
		if err != nil {
			return 0, err
		}
		imported += tag.RowsAffected()
	}
	if _, err = tx.Exec(ctx, `UPDATE catalog_plans SET stock=stock+$1,version=version+1,updated_at=now() WHERE id=$2`, imported, in.Plan); err != nil {
		return 0, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO audit_events(id,actor_role,actor_id,action,target,detail) VALUES($1,'admin',$2,'inventory-import',$3,$4)`, security.ID(), actor.Subject, in.Plan, raw(map[string]any{"imported": imported, "submitted": len(in.Values), "note": note})); err != nil {
		return 0, err
	}
	return imported, tx.Commit(ctx)
}

func (s *Service) InventoryView(ctx context.Context, plan string) (any, error) {
	where, args := "", []any{}
	if plan != "" {
		where, args = " WHERE plan=$1", append(args, plan)
	}
	countWhere := ""
	if plan != "" {
		countWhere = " AND p.id=$1"
	}
	counts, err := orders.Rows(ctx, s.Store.DB, `SELECT p.id plan,count(i.id) FILTER (WHERE i.state='available') available,count(i.id) FILTER (WHERE i.state='reserved') reserved,count(i.id) FILTER (WHERE i.state='allocated') allocated,count(i.id) FILTER (WHERE i.state='delivered') delivered,count(i.id) FILTER (WHERE i.state='quarantined') quarantined FROM catalog_plans p LEFT JOIN inventory_items i ON i.plan=p.id WHERE p.supplier='inventory'`+countWhere+` GROUP BY p.id ORDER BY p.id`, args...)
	if err != nil {
		return nil, err
	}
	items, err := orders.Rows(ctx, s.Store.DB, `SELECT id,plan,state,order_id,created_at,updated_at,version FROM inventory_items`+where+` ORDER BY created_at DESC,id DESC LIMIT 1000`, args...)
	if err != nil {
		return nil, err
	}
	return map[string]any{"plans": counts, "items": items}, nil
}

// paymentClosed requires durable channel evidence (or an order cancelled before
// a payment row was ever created). Never release pending/unknown/expired rows.
func paymentClosed(ctx context.Context, tx pgx.Tx, id string) (bool, error) {
	var closed bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM payments WHERE order_id=$1 AND state='closed') AND EXISTS(SELECT 1 FROM orders WHERE id=$1 AND refunded_cents=0) OR (NOT EXISTS(SELECT 1 FROM payments WHERE order_id=$1) AND EXISTS(SELECT 1 FROM orders WHERE id=$1 AND status='cancelled' AND refunded_cents=0))`, id).Scan(&closed)
	return closed, err
}

func (s *Service) InventoryAct(ctx context.Context, token, id string, in InventoryAction) error {
	if in.Action != "quarantine" && in.Action != "release" || in.Version == nil {
		return fault.New(400, "库存操作或版本无效。")
	}
	note, err := inventoryNote(in.Note)
	if err != nil {
		return err
	}
	tx, err := s.Store.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	actor, err := s.Auth.Require(ctx, tx, "admin", token)
	if err != nil {
		return err
	}
	var plan string
	if err = tx.QueryRow(ctx, `SELECT plan FROM inventory_items WHERE id=$1`, id).Scan(&plan); err != nil {
		return err
	}
	// Same plan -> item lock order as checkout avoids cross-transaction deadlocks.
	var stock int64
	if err = tx.QueryRow(ctx, `SELECT stock FROM catalog_plans WHERE id=$1 FOR UPDATE`, plan).Scan(&stock); err != nil {
		return err
	}
	var item InventoryItem
	if err = tx.QueryRow(ctx, `SELECT id,plan,state,order_id,created_at,updated_at,version FROM inventory_items WHERE id=$1 FOR UPDATE`, id).Scan(&item.ID, &item.Plan, &item.State, &item.OrderID, &item.CreatedAt, &item.UpdatedAt, &item.Version); err != nil {
		return err
	}
	if item.Version != *in.Version {
		return orders.Conflict()
	}
	var orderID any
	if item.OrderID != nil {
		orderID = *item.OrderID
	}
	now := time.Now().UnixMilli()
	var result pgconn.CommandTag

	switch in.Action {
	case "quarantine":
		// Administrators may remove available credentials from the pool; bound
		// credentials require reconciliation so allocation/refunds stay coherent.
		if item.State != "available" {
			return fault.New(409, "仅可隔离未绑定的库存资料。")
		}
		result, err = tx.Exec(ctx, `UPDATE inventory_items SET state='quarantined',updated_at=$1,version=version+1 WHERE id=$2 AND state='available'`, now, id)
		if err == nil && result.RowsAffected() == 1 {
			_, err = tx.Exec(ctx, `UPDATE catalog_plans SET stock=GREATEST(stock-1,0),version=version+1,updated_at=now() WHERE id=$1`, item.Plan)
		}
	case "release":
		if item.State != "reserved" || item.OrderID == nil {
			return fault.New(409, "仅未发货的已预留库存可释放。")
		}
		closed, e := paymentClosed(ctx, tx, *item.OrderID)
		if e != nil {
			return e
		}
		if !closed {
			return fault.New(409, "原订单尚未确认关闭或取消，不能释放库存。")
		}
		result, err = tx.Exec(ctx, `UPDATE inventory_items SET state='available',order_id=NULL,updated_at=$1,version=version+1 WHERE id=$2 AND state='reserved'`, now, id)
		if err == nil && result.RowsAffected() == 1 {
			_, err = tx.Exec(ctx, `UPDATE catalog_plans SET stock=GREATEST(stock+1,0),version=version+1,updated_at=now() WHERE id=$1`, item.Plan)
		}
	}
	if err != nil {
		return err
	}
	if result.RowsAffected() != 1 {
		return orders.Conflict()
	}
	if _, err = tx.Exec(ctx, `INSERT INTO audit_events(id,actor_role,actor_id,action,target,detail) VALUES($1,'admin',$2,$3,$4,$5)`, security.ID(), actor.Subject, "inventory-"+in.Action, id, raw(map[string]any{"plan": item.Plan, "order_id": orderID, "previous_state": item.State, "note": note})); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) ReconcileInventory(ctx context.Context) error {
	var first error
	// Bound, paid orders are retried idempotently. Delivered items never recycle.
	rows, err := orders.Rows(ctx, s.Store.DB, `SELECT i.order_id FROM inventory_items i JOIN orders o ON o.id=i.order_id WHERE i.state IN ('reserved','allocated') AND (o.status IN('session','processing') OR (i.state='allocated' AND EXISTS(SELECT 1 FROM email_deliveries d WHERE d.order_id=o.id AND d.status='sent'))) AND o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.refund_hold=0 AND o.refunded_cents=0 AND o.redemption_blocked=0 ORDER BY i.updated_at LIMIT 10`)
	if err != nil {
		first = err
	} else {
		for _, row := range rows {
			if err = s.FulfillInventory(ctx, row["order_id"].(string)); err != nil && first == nil {
				first = err
			}
		}
	}
	// Release only proven-closed reservations. Refunded/cancelled allocated or
	// merely reserved credentials are quarantined, never resold.
	_, err = s.Store.DB.Exec(ctx, `WITH plans AS (
		SELECT p.id FROM catalog_plans p WHERE p.id IN (SELECT i.plan FROM inventory_items i WHERE i.state='reserved') ORDER BY p.id FOR UPDATE
	), candidates AS (
		SELECT i.id,i.state,i.plan,i.order_id,o.status order_status,o.refunded_cents FROM inventory_items i JOIN orders o ON o.id=i.order_id
		WHERE i.state='reserved' AND (o.status='cancelled' OR o.refunded_cents>0)
		FOR UPDATE OF i SKIP LOCKED
	), closed AS (
		SELECT c.* FROM candidates c WHERE EXISTS(SELECT 1 FROM payments p WHERE p.order_id=c.order_id AND p.state='closed') OR (c.order_status='cancelled' AND c.refunded_cents=0 AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.order_id=c.order_id))
	), released AS (
		UPDATE inventory_items i SET state='available',order_id=NULL,updated_at=$1,version=i.version+1 FROM closed c WHERE i.id=c.id RETURNING c.plan
	), quarantined AS (
		UPDATE inventory_items i SET state='quarantined',updated_at=$1,version=i.version+1 FROM candidates c WHERE i.id=c.id AND c.id NOT IN (SELECT id FROM closed) RETURNING i.id
	) UPDATE catalog_plans p SET stock=p.stock+(SELECT count(*) FROM released r WHERE r.plan=p.id),version=p.version+1,updated_at=now()
	FROM plans l WHERE p.id=l.id AND p.id IN (SELECT plan FROM released)`, time.Now().UnixMilli())
	if err != nil && first == nil {
		first = err
	}
	_, err = s.Store.DB.Exec(ctx, `UPDATE inventory_items i SET state='quarantined',updated_at=$1,version=i.version+1 FROM orders o WHERE o.id=i.order_id AND i.state='allocated' AND (o.status='cancelled' OR o.refunded_cents>0)`, time.Now().UnixMilli())
	if err != nil && first == nil {
		first = err
	}
	return first
}
