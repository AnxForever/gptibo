package integration_test

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"gptibo/storefront/internal/auth"
	"gptibo/storefront/internal/delivery"
	"gptibo/storefront/internal/httpapi"
	"gptibo/storefront/internal/orders"
	"gptibo/storefront/internal/procurement"
	"gptibo/storefront/internal/store"
)

const adobePlan = "adobe-creative-cloud-1m"

// Keep the helper compact while reusing the repository's authenticated fixture.
func newInventoryService(t *testing.T) (*procurement.Service, *auth.Service, http.Handler, *http.Cookie, *frozenMail) {
	t.Helper()
	_, app, a, base, loginMail := identityFixture(t)
	admin := login(t, base, loginMail, "admin", "")
	fake := &frozenMail{}
	s := &procurement.Service{Store: app, Auth: a, CredentialSecret: strings.Repeat("a1", 32), Delivery: delivery.Service{Store: app, Auth: a, Sender: fake, Origin: testOrigin}}
	s.Prepare()
	h := httpapi.Router(app, "inventory-fixture", slog.New(slog.NewTextHandler(io.Discard, nil)), httpapi.Options{Origin: testOrigin, Auth: a, MailSender: fake, Procurement: s})
	return s, a, h, admin, fake
}

func insertInventoryOrder(t *testing.T, owner *store.Store, id, status, payment string, blocked, hold, refund int64) {
	t.Helper()
	now := time.Now().UnixMilli()
	execSQL(t, owner, `INSERT INTO orders(id,owner_hash,idempotency_key,plan,plan_name,price_cents,mode,payment_status,status,customer_email,created_at,updated_at,last_event_id,delivery_kind,procurement_kind,redemption_blocked,refund_hold,refunded_cents) VALUES($1,'owner',$1,$2,'Adobe',10000,'live',$4,$3,'buyer@example.test',$5,$5,'initial','cdk','inventory',$6,$7,$8)`, id, adobePlan, status, payment, now, blocked, hold, refund)
}

func reserveForOrder(t *testing.T, s *procurement.Service, id string) error {
	t.Helper()
	tx, err := s.Store.DB.Begin(context.Background())
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	err = s.Snapshot(context.Background(), tx, orders.Order{ID: id, Plan: adobePlan, Price: 10000, ProcurementKind: "inventory"}, orders.CreateInput{})
	if err == nil {
		err = tx.Commit(context.Background())
	}
	return err
}

func TestAdobeInventoryImportValidationAndEncryption(t *testing.T) {
	s, _, h, admin, _ := newInventoryService(t)
	// Seeded disabled plan must be present, correctly priced and warranty-free.
	var price int64
	var enabled, partner, warranty bool
	var supplier, deliveryKind, product string
	if err := s.Store.DB.QueryRow(context.Background(), `SELECT price_cents,enabled,partner_enabled,supports_warranty,supplier,delivery_kind,product_id FROM catalog_plans WHERE id=$1`, adobePlan).Scan(&price, &enabled, &partner, &warranty, &supplier, &deliveryKind, &product); err != nil {
		t.Fatal(err)
	}
	if price != 10000 || enabled || partner || warranty || supplier != "inventory" || deliveryKind != "cdk" || product != "adobe" {
		t.Fatal("incorrect Adobe seed")
	}
	for _, values := range [][]string{nil, {"a\x00b"}, {strings.Repeat("x", 8193)}, make([]string, 51)} {
		object(t, request(h, "POST", "/api/admin/inventory", map[string]any{"plan": adobePlan, "values": values, "note": "invalid"}, admin), 400)
	}
	values := []string{"user@example.invalid\r\npassword\tvalue", "user@example.invalid\npassword\tvalue", "second@example.invalid\npw"}
	out := object(t, request(h, "POST", "/api/admin/inventory", map[string]any{"plan": adobePlan, "values": values, "note": "fixture import"}, admin), 200)
	if out["imported"].(float64) != 2 {
		t.Fatal("normalized duplicate was imported")
	}
	view := object(t, request(h, "GET", "/api/admin/inventory?plan="+adobePlan, nil, admin), 200)
	if len(view["items"].([]any)) != 2 || len(view["plans"].([]any)) != 1 {
		t.Fatal("inventory metadata missing")
	}
	if strings.Contains(fmt.Sprint(view), "credential") || strings.Contains(fmt.Sprint(view), "password") {
		t.Fatal("private inventory fields leaked")
	}
	var ciphertext []byte
	if err := s.Store.DB.QueryRow(context.Background(), `SELECT credential_ciphertext FROM inventory_items WHERE plan=$1 LIMIT 1`, adobePlan).Scan(&ciphertext); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(ciphertext), "user@example.invalid") || strings.Contains(string(ciphertext), "password") {
		t.Fatal("plaintext stored in bytea")
	}
	var audit string
	if err := s.Store.DB.QueryRow(context.Background(), `SELECT detail::text FROM audit_events WHERE action='inventory-import'`).Scan(&audit); err != nil || strings.Contains(audit, "example.invalid") || strings.Contains(audit, "password") {
		t.Fatal("payload leaked to audit", err)
	}
}

func TestAdobeInventoryReservationCannotOversell(t *testing.T) {
	s, _, h, admin, _ := newInventoryService(t)
	values := make([]string, 8)
	for i := range values {
		values[i] = fmt.Sprintf("user%d@example.invalid\npw", i)
	}
	object(t, request(h, "POST", "/api/admin/inventory", map[string]any{"plan": adobePlan, "values": values, "note": "stock"}, admin), 200)
	for i := 0; i < 12; i++ {
		insertInventoryOrder(t, s.Store, fmt.Sprintf("RESERVE-%d", i), "pending", "unpaid", 0, 0, 0)
	}
	var wg sync.WaitGroup
	errs := make(chan error, 12)
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs <- reserveForOrder(t, s, fmt.Sprintf("RESERVE-%d", i))
		}(i)
	}
	wg.Wait()
	close(errs)
	success := 0
	for err := range errs {
		if err == nil {
			success++
		}
	}
	if success != 8 {
		t.Fatalf("reserved %d of 8 items", success)
	}
	var stock, reserved int
	if err := s.Store.DB.QueryRow(context.Background(), `SELECT (SELECT stock FROM catalog_plans WHERE id=$1),(SELECT count(*) FROM inventory_items WHERE state='reserved')`, adobePlan).Scan(&stock, &reserved); err != nil || stock != 0 || reserved != 8 {
		t.Fatal("stock or reservations diverged", stock, reserved, err)
	}
}

func TestAdobeInventoryFulfillmentIsIdempotentAndFlagsBlock(t *testing.T) {
	s, _, h, admin, fake := newInventoryService(t)
	object(t, request(h, "POST", "/api/admin/inventory", map[string]any{"plan": adobePlan, "values": []string{"paid@example.invalid\nsecret-line-1\nsecret-line-2", "held@example.invalid\npw", "unpaid@example.invalid\npw"}, "note": "delivery"}, admin), 200)
	insertInventoryOrder(t, s.Store, "INV-PAID", "session", "paid", 0, 0, 0)
	insertInventoryOrder(t, s.Store, "INV-HELD", "session", "paid", 0, 1, 0)
	insertInventoryOrder(t, s.Store, "INV-UNPAID", "pending", "unpaid", 0, 0, 0)
	for _, id := range []string{"INV-PAID", "INV-HELD", "INV-UNPAID"} {
		if err := reserveForOrder(t, s, id); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"INV-HELD", "INV-UNPAID"} {
		if err := s.Fulfill(context.Background(), id); err != nil {
			t.Fatal(err)
		}
	}
	if len(fake.bodies) != 0 {
		t.Fatal("ineligible order sent")
	}
	if err := s.Fulfill(context.Background(), "INV-PAID"); err != nil {
		t.Fatal(err)
	}
	if err := s.Fulfill(context.Background(), "INV-PAID"); err != nil {
		t.Fatal(err)
	}
	if len(fake.bodies) != 1 || !strings.Contains(fake.bodies[0], "paid@example.invalid") {
		t.Fatal("duplicate or missing frozen delivery")
	}
	// Simulate interruption after the mail commit but before item delivery.
	execSQL(t, s.Store, `UPDATE inventory_items SET state='allocated' WHERE order_id='INV-PAID'`)
	if err := s.Fulfill(context.Background(), "INV-PAID"); err != nil {
		t.Fatal(err)
	}
	if len(fake.bodies) != 1 {
		t.Fatal("crash recovery resent mail")
	}
	var state string
	if err := s.Store.DB.QueryRow(context.Background(), `SELECT state FROM inventory_items WHERE order_id='INV-PAID'`).Scan(&state); err != nil || state != "delivered" {
		t.Fatal("item not delivered", state, err)
	}
	if err := s.ReconcileInventory(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(fake.bodies) != 1 {
		t.Fatal("delivered item recycled")
	}
	view := object(t, request(h, "GET", "/api/admin/orders/INV-PAID", nil, admin), 200)
	if strings.Contains(fmt.Sprint(view), "credential_ciphertext") {
		t.Fatal("admin order view leaked inventory ciphertext")
	}
	object(t, request(h, "POST", "/api/admin/orders/INV-PAID/delivery", map[string]any{"action": "save", "version": 0, "orderVersion": 3, "value": "REPLACEMENT", "instructions": "replacement"}, admin), 409)
}

func TestAdobeInventoryReleaseQuarantineAndPendingSafety(t *testing.T) {
	s, _, h, admin, _ := newInventoryService(t)
	object(t, request(h, "POST", "/api/admin/inventory", map[string]any{"plan": adobePlan, "values": []string{"a@example.invalid\npw", "b@example.invalid\npw", "c@example.invalid\npw"}, "note": "lifecycle"}, admin), 200)
	for _, id := range []string{"INV-CLOSED", "INV-PENDING", "INV-REFUND"} {
		insertInventoryOrder(t, s.Store, id, "pending", "unpaid", 0, 0, 0)
		if err := reserveForOrder(t, s, id); err != nil {
			t.Fatal(err)
		}
	}
	execSQL(t, s.Store, `UPDATE orders SET status='cancelled' WHERE id='INV-CLOSED'`)
	execSQL(t, s.Store, `INSERT INTO payments(order_id,provider,account,amount_cents,state,expires_at,created_at,updated_at) VALUES('INV-CLOSED','fixture','fixture',10000,'closed',$1,$1,$1)`, time.Now().UnixMilli())
	execSQL(t, s.Store, `UPDATE orders SET status='cancelled',refunded_cents=10000 WHERE id='INV-REFUND'`)
	var pendingVersion, closedVersion int64
	s.Store.DB.QueryRow(context.Background(), `SELECT version FROM inventory_items WHERE order_id='INV-PENDING'`).Scan(&pendingVersion)
	s.Store.DB.QueryRow(context.Background(), `SELECT version FROM inventory_items WHERE order_id='INV-CLOSED'`).Scan(&closedVersion)
	pendingID := itemIDForOrder(t, s, "INV-PENDING")
	closedID := itemIDForOrder(t, s, "INV-CLOSED")
	refundID := itemIDForOrder(t, s, "INV-REFUND")
	object(t, request(h, "POST", "/api/admin/inventory/"+pendingID, map[string]any{"action": "release", "version": pendingVersion, "note": "unsafe"}, admin), 409)
	object(t, request(h, "POST", "/api/admin/inventory/"+closedID, map[string]any{"action": "release", "version": closedVersion, "note": "verified closed"}, admin), 200)
	if err := s.ReconcileInventory(context.Background()); err != nil {
		t.Fatal(err)
	}
	var pending, closed, refunded string
	s.Store.DB.QueryRow(context.Background(), `SELECT state FROM inventory_items WHERE id=$1`, pendingID).Scan(&pending)
	s.Store.DB.QueryRow(context.Background(), `SELECT state FROM inventory_items WHERE id=$1`, closedID).Scan(&closed)
	s.Store.DB.QueryRow(context.Background(), `SELECT state FROM inventory_items WHERE id=$1`, refundID).Scan(&refunded)
	if pending != "reserved" || closed != "available" || refunded != "quarantined" {
		t.Fatal("unsafe lifecycle transition", pending, closed, refunded)
	}
}

func itemIDForOrder(t *testing.T, s *procurement.Service, orderID string) string {
	t.Helper()
	var id string
	if err := s.Store.DB.QueryRow(context.Background(), `SELECT id FROM inventory_items WHERE order_id=$1`, orderID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}
