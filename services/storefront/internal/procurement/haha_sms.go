package procurement

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"gptibo/storefront/internal/fault"
	"gptibo/storefront/internal/orders"
	"gptibo/storefront/internal/security"
)

// HahaSMS is a per-code SMS reception channel. The deployment holds the real
// API origin and key; source only carries the neutral configuration names.
//
// Billing happens when a verification code is received, so a paid order can
// safely acquire a number, let the buyer use it, and cancel or expire without
// consuming a count. An order is completed after the code is delivered so the
// concurrent-holding slot is released promptly.
var (
	ErrHahaAuth        = errors.New("haha sms credential rejected")
	ErrHahaInvalid     = errors.New("haha sms request invalid")
	ErrHahaNotFound    = errors.New("haha sms order not found")
	ErrHahaConflict    = errors.New("haha sms operation conflict")
	ErrHahaRate        = errors.New("haha sms rate limited")
	ErrHahaUnavailable = errors.New("haha sms unavailable")
	ErrHahaQuota       = errors.New("haha sms quota exhausted")
)

var hahaPhonePattern = regexp.MustCompile(`^\+?[0-9]{6,20}$`)
var hahaCodePattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,16}$`)

type HahaSMS struct {
	Base      string
	Key       string
	CostCents int64
	HTTP      *http.Client
}

func NewHahaSMS(base, key string, costCents int64) (*HahaSMS, error) {
	u, e := url.Parse(base)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/" && u.Path != "/api/v1") || u.RawQuery != "" || u.Fragment != "" || key == "" || len(key) > 256 || costCents <= 0 || costCents > 10000000 {
		return nil, errors.New("invalid HahaSMS configuration")
	}
	return &HahaSMS{Base: strings.TrimRight(base, "/"), Key: key, CostCents: costCents, HTTP: client(20)}, nil
}

type HahaOrder struct {
	ID                 string `json:"id"`
	State              string `json:"state"`
	Channel            string `json:"channel"`
	Phone              string `json:"phone"`
	FormattedPhone     string `json:"formattedPhone"`
	Region             string `json:"region"`
	CountryName        string `json:"countryName"`
	DialCode           string `json:"dialCode"`
	SMSCode            string `json:"smsCode"`
	SMSCount           int    `json:"smsCount"`
	CanRequestNextSms  bool   `json:"canRequestNextSms"`
	ReplaceCount       int    `json:"replaceCount"`
	MaxReplaces        int    `json:"maxReplaces"`
	ReplaceAvailableAt int64  `json:"replaceAvailableAt"`
	ExpiresAt          int64  `json:"expiresAt"`
	CreatedAt          int64  `json:"createdAt"`
	ReceivedAt         int64  `json:"receivedAt"`
	FinishedAt         int64  `json:"finishedAt"`
	Error              string `json:"error"`
}

type HahaBalance struct {
	Quota     int64  `json:"quota"`
	Used      int64  `json:"used"`
	Reserved  int64  `json:"reserved"`
	Remaining int64  `json:"remaining"`
	Available int64  `json:"available"`
	Status    string `json:"status"`
}

type hahaEnvelope struct {
	OK                    bool         `json:"ok"`
	Now                   int64        `json:"now"`
	Error                 string       `json:"error"`
	Acquiring             bool         `json:"acquiring"`
	Order                 *HahaOrder   `json:"order"`
	Card                  *HahaBalance `json:"card"`
	ReceivedBeforeReplace bool         `json:"receivedBeforeReplace"`
	SMSCode               string       `json:"smsCode"`
}

func (h *HahaSMS) do(ctx context.Context, method, path string, body any) (hahaEnvelope, error) {
	var out hahaEnvelope
	if h == nil || h.HTTP == nil || !strings.HasPrefix(path, "/") || strings.Contains(path, "..") || strings.ContainsAny(path, "?#") {
		return out, errors.New("invalid haha sms request")
	}
	var reader io.Reader
	if method == http.MethodPost {
		payload := []byte("{}")
		if body != nil {
			payload, _ = json.Marshal(body)
		}
		reader = bytes.NewReader(payload)
	}
	req, e := http.NewRequestWithContext(ctx, method, h.Base+path, reader)
	if e != nil {
		return out, e
	}
	req.Header.Set("Authorization", "Bearer "+h.Key)
	req.Header.Set("Accept", "application/json")
	if method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	res, e := h.HTTP.Do(req)
	if e != nil {
		return out, ErrHahaUnavailable
	}
	defer res.Body.Close()
	payload, e := readResponse(res)
	if e != nil {
		return out, ErrHahaUnavailable
	}
	if res.StatusCode != http.StatusOK {
		// Never surface upstream error text verbatim to buyers.
		switch res.StatusCode {
		case http.StatusBadRequest:
			return out, ErrHahaInvalid
		case http.StatusUnauthorized, http.StatusForbidden:
			return out, ErrHahaAuth
		case http.StatusNotFound:
			return out, ErrHahaNotFound
		case http.StatusConflict:
			return out, ErrHahaConflict
		case http.StatusTooManyRequests:
			return out, ErrHahaRate
		default:
			return out, ErrHahaUnavailable
		}
	}
	if json.Unmarshal(payload, &out) != nil || !out.OK {
		return hahaEnvelope{}, ErrHahaUnavailable
	}
	return out, nil
}

func normalizeHahaOrder(o *HahaOrder) (HahaOrder, error) {
	if o == nil || !identifier.MatchString(o.ID) {
		return HahaOrder{}, errors.New("invalid haha sms order")
	}
	switch o.State {
	case "acquiring", "waiting_sms", "received", "completed", "cancelled", "expired":
	default:
		return HahaOrder{}, errors.New("invalid haha sms order state")
	}
	if len(o.Phone) > 32 || len(o.FormattedPhone) > 48 || len(o.CountryName) > 64 || len(o.Region) > 16 || len(o.SMSCode) > 16 || len(o.Channel) > 32 || len(o.Error) > 256 {
		return HahaOrder{}, errors.New("invalid haha sms order fields")
	}
	if o.Phone != "" && !hahaPhonePattern.MatchString(o.Phone) {
		return HahaOrder{}, errors.New("invalid haha sms phone")
	}
	if o.FormattedPhone != "" && strings.ContainsAny(o.FormattedPhone, "\r\n\t<>") {
		return HahaOrder{}, errors.New("invalid haha sms formatted phone")
	}
	if o.SMSCode != "" && !hahaCodePattern.MatchString(o.SMSCode) {
		o.SMSCode = ""
	}
	if o.ReplaceCount < 0 || o.ReplaceCount > 100 || o.MaxReplaces < 0 || o.MaxReplaces > 100 || o.SMSCount < 0 || o.SMSCount > 100 || o.ReplaceAvailableAt < 0 || o.ExpiresAt < 0 || o.CreatedAt < 0 || o.ReceivedAt < 0 || o.FinishedAt < 0 {
		return HahaOrder{}, errors.New("invalid haha sms order counters")
	}
	return *o, nil
}

func (h *HahaSMS) Balance(ctx context.Context) (HahaBalance, error) {
	env, e := h.do(ctx, http.MethodGet, "/balance", nil)
	if e != nil {
		return HahaBalance{}, e
	}
	if env.Card == nil {
		return HahaBalance{}, ErrHahaUnavailable
	}
	if env.Card.Status != "" && env.Card.Status != "active" {
		return HahaBalance{}, ErrHahaAuth
	}
	if env.Card.Available < 0 || env.Card.Quota < 0 || env.Card.Used < 0 || env.Card.Reserved < 0 || env.Card.Remaining < 0 {
		return HahaBalance{}, ErrHahaUnavailable
	}
	return *env.Card, nil
}

func (h *HahaSMS) Acquire(ctx context.Context) (HahaOrder, error) {
	env, e := h.do(ctx, http.MethodPost, "/sms/acquire", map[string]any{})
	if e != nil {
		return HahaOrder{}, e
	}
	return normalizeHahaOrder(env.Order)
}

func (h *HahaSMS) Order(ctx context.Context, id string) (HahaOrder, error) {
	if !identifier.MatchString(id) {
		return HahaOrder{}, errors.New("invalid haha sms order id")
	}
	env, e := h.do(ctx, http.MethodGet, "/sms/orders/"+url.PathEscape(id), nil)
	if e != nil {
		return HahaOrder{}, e
	}
	o, e := normalizeHahaOrder(env.Order)
	if e != nil {
		return HahaOrder{}, e
	}
	if o.ID != id {
		return HahaOrder{}, errors.New("haha sms order identity mismatch")
	}
	return o, nil
}

func (h *HahaSMS) Replace(ctx context.Context, id string) (HahaOrder, bool, string, error) {
	if !identifier.MatchString(id) {
		return HahaOrder{}, false, "", errors.New("invalid haha sms order id")
	}
	env, e := h.do(ctx, http.MethodPost, "/sms/orders/"+url.PathEscape(id)+"/replace", map[string]any{})
	if e != nil {
		return HahaOrder{}, false, "", e
	}
	o, e := normalizeHahaOrder(env.Order)
	if e != nil {
		return HahaOrder{}, false, "", e
	}
	if o.ID != id {
		return HahaOrder{}, false, "", errors.New("haha sms order identity mismatch")
	}
	code := env.SMSCode
	if code == "" {
		code = o.SMSCode
	}
	if code != "" && !hahaCodePattern.MatchString(code) {
		code = ""
	}
	return o, env.ReceivedBeforeReplace && code != "", code, nil
}

func (h *HahaSMS) Cancel(ctx context.Context, id string) error {
	if !identifier.MatchString(id) {
		return errors.New("invalid haha sms order id")
	}
	_, e := h.do(ctx, http.MethodPost, "/sms/orders/"+url.PathEscape(id)+"/cancel", map[string]any{})
	return e
}

func (h *HahaSMS) Complete(ctx context.Context, id string) error {
	if !identifier.MatchString(id) {
		return errors.New("invalid haha sms order id")
	}
	_, e := h.do(ctx, http.MethodPost, "/sms/orders/"+url.PathEscape(id)+"/complete", map[string]any{})
	return e
}

func hahaFault(e error) error {
	switch {
	case errors.Is(e, ErrHahaInvalid):
		return fault.New(400, "接码请求无效，请刷新后重试。")
	case errors.Is(e, ErrHahaAuth):
		return fault.New(503, "接码服务暂时不可用，请稍后重试。")
	case errors.Is(e, ErrHahaNotFound):
		return fault.New(409, "接码订单已结束，请刷新订单。")
	case errors.Is(e, ErrHahaConflict):
		return fault.New(409, "接码通道繁忙或次数不足，请稍后重试。")
	case errors.Is(e, ErrHahaRate):
		return fault.New(429, "操作过于频繁，请稍后再试。")
	case errors.Is(e, ErrHahaQuota):
		return fault.New(409, "接码次数不足，请稍后重试。")
	}
	return fault.New(503, "接码服务暂时不可用，请稍后重试。")
}

type hahaRow struct {
	OrderID            string
	CredentialHash     string
	APIBase            string
	CostCents          int64
	State              string
	SupplierOrder      *string
	Phone              string
	FormattedPhone     string
	Country            string
	SMSCode            string
	SMSCount           int
	ReplaceCount       int
	MaxReplaces        int
	ReplaceAvailableAt int64
	ExpiresAt          int64
	ReceivedAt         *int64
	ActualCostCents    *int64
	LeaseToken         *string
	LeaseUntil         int64
	NextCheckAt        int64
	UpdatedAt          int64
}

func findHahaRow(ctx context.Context, q orders.Query, id string, lock bool) (hahaRow, error) {
	var r hahaRow
	sql := `SELECT order_id,credential_hash,api_base,cost_cents,state,supplier_order,phone,formatted_phone,country,sms_code,sms_count,replace_count,max_replaces,replace_available_at,expires_at,received_at,actual_cost_cents,lease_token,lease_until,next_check_at,updated_at FROM haha_sms_orders WHERE order_id=$1`
	if lock {
		sql += ` FOR UPDATE`
	}
	e := q.QueryRow(ctx, sql, id).Scan(&r.OrderID, &r.CredentialHash, &r.APIBase, &r.CostCents, &r.State, &r.SupplierOrder, &r.Phone, &r.FormattedPhone, &r.Country, &r.SMSCode, &r.SMSCount, &r.ReplaceCount, &r.MaxReplaces, &r.ReplaceAvailableAt, &r.ExpiresAt, &r.ReceivedAt, &r.ActualCostCents, &r.LeaseToken, &r.LeaseUntil, &r.NextCheckAt, &r.UpdatedAt)
	return r, e
}

func (s *Service) hahaCredentialOK(r hahaRow) bool {
	return s.HahaSMS != nil && r.APIBase == s.HahaSMS.Base && r.CredentialHash == security.Hash(s.HahaSMS.Key)
}

func hahaDisplayPhone(o HahaOrder) string {
	if o.FormattedPhone != "" {
		return o.FormattedPhone
	}
	return o.Phone
}

func hahaEnded(state string) bool {
	return state == "received" || state == "completed" || state == "cancelled" || state == "expired" || state == "failed"
}

func sameStringPtr(a, b *string) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}

// SmsActionInput is the buyer-facing action payload for live SMS orders.
type SmsActionInput struct {
	Action  string `json:"action"`
	Version *int64 `json:"version"`
}

// SmsAction performs a buyer-triggered step on a live SMS order.
func (s *Service) SmsAction(ctx context.Context, id string, access *orders.Access, in SmsActionInput) (orders.Order, error) {
	if in.Version == nil || *in.Version < 0 {
		return orders.Order{}, fault.New(400, "请提供订单版本。")
	}
	switch in.Action {
	case "acquire-phone":
		return s.hahaAcquire(ctx, id, access, *in.Version)
	case "replace-phone":
		return s.hahaReplace(ctx, id, access, *in.Version)
	case "cancel-sms":
		return s.hahaCancel(ctx, id, access, *in.Version)
	}
	return orders.Order{}, fault.New(400, "接码操作无效。")
}

func (s *Service) hahaAcquire(ctx context.Context, id string, access *orders.Access, version int64) (orders.Order, error) {
	if s.HahaSMS == nil {
		return orders.Order{}, fault.New(503, "接码服务暂时不可用。")
	}
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return orders.Order{}, e
	}
	defer tx.Rollback(ctx)
	o, e := orders.Get(ctx, tx, id, access, true)
	if e != nil {
		return o, e
	}
	if o.Version != version {
		return o, orders.Conflict()
	}
	if s.kindOf(o) != "haha_sms" {
		return o, fault.New(409, "该订单不支持接码操作。")
	}
	if o.Mode != "live" || o.Test != 0 || o.Payment != "paid" || o.Status != "session" || o.Hold != 0 || o.Refunded != 0 || o.Blocked != 0 {
		return o, fault.New(409, "当前订单状态不支持获取手机号，请刷新订单。")
	}
	if !s.Enabled(o.Plan) {
		return o, fault.New(409, "接码服务暂未开放。")
	}
	r, e := findHahaRow(ctx, tx, id, true)
	if e != nil {
		return o, e
	}
	if !s.hahaCredentialOK(r) {
		return o, fault.New(409, "接码账户已变化，请联系管理员核对。")
	}
	if r.SupplierOrder != nil && r.State != "prepared" {
		return o, nil
	}
	if r.State != "prepared" {
		return o, fault.New(409, "正在获取手机号，请稍候。")
	}
	now := time.Now().UnixMilli()
	lease := security.ID()
	tag, e := tx.Exec(ctx, `UPDATE haha_sms_orders SET state='requesting',lease_token=$1,lease_until=$2,updated_at=$3 WHERE order_id=$4 AND state='prepared' AND lease_until<=$3`, lease, now+45000, now, id)
	if e != nil {
		return o, e
	}
	if tag.RowsAffected() != 1 {
		return o, orders.Conflict()
	}
	if e = tx.Commit(ctx); e != nil {
		return o, e
	}
	callCtx, cancel := context.WithTimeout(ctx, 35*time.Second)
	up, e := s.HahaSMS.Acquire(callCtx)
	cancel()
	if e != nil {
		cleanup, stop := context.WithTimeout(context.Background(), 3*time.Second)
		_, _ = s.Store.DB.Exec(cleanup, `UPDATE haha_sms_orders SET state='prepared',lease_token=NULL,lease_until=0,updated_at=$1 WHERE order_id=$2 AND lease_token=$3 AND state='requesting'`, time.Now().UnixMilli(), id, lease)
		stop()
		return orders.Order{}, hahaFault(e)
	}
	tx2, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return orders.Order{}, e
	}
	defer tx2.Rollback(ctx)
	o, e = orders.Get(ctx, tx2, id, nil, true)
	if e != nil {
		return o, e
	}
	r, e = findHahaRow(ctx, tx2, id, true)
	if e != nil {
		return o, e
	}
	if r.LeaseToken == nil || *r.LeaseToken != lease || r.State != "requesting" {
		return o, orders.Conflict()
	}
	tag, e = tx2.Exec(ctx, `UPDATE haha_sms_orders SET supplier_order=$1 WHERE order_id=$2 AND (supplier_order IS NULL OR supplier_order=$1)`, up.ID, id)
	if e != nil {
		return o, e
	}
	if tag.RowsAffected() != 1 {
		return o, orders.Conflict()
	}
	updated, state, e := s.hahaApply(ctx, tx2, o, r, up, time.Now().UnixMilli())
	if e != nil {
		return o, e
	}
	if e = tx2.Commit(ctx); e != nil {
		return o, e
	}
	if state == "received" || state == "completed" {
		cleanup, stop := context.WithTimeout(context.Background(), 10*time.Second)
		if s.HahaSMS.Complete(cleanup, up.ID) == nil {
			_, _ = s.Store.DB.Exec(cleanup, `UPDATE haha_sms_orders SET state='completed',updated_at=$1 WHERE order_id=$2 AND state='received'`, time.Now().UnixMilli(), id)
		}
		stop()
	}
	return updated, nil
}

func (s *Service) hahaReplace(ctx context.Context, id string, access *orders.Access, version int64) (orders.Order, error) {
	if s.HahaSMS == nil {
		return orders.Order{}, fault.New(503, "接码服务暂时不可用。")
	}
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return orders.Order{}, e
	}
	defer tx.Rollback(ctx)
	o, e := orders.Get(ctx, tx, id, access, true)
	if e != nil {
		return o, e
	}
	if o.Version != version {
		return o, orders.Conflict()
	}
	if s.kindOf(o) != "haha_sms" || o.Mode != "live" || o.Test != 0 || o.Payment != "paid" || o.Status != "processing" || o.Hold != 0 || o.Refunded != 0 || o.Blocked != 0 {
		return o, fault.New(409, "当前订单状态不支持更换号码。")
	}
	if !s.Enabled(o.Plan) {
		return o, fault.New(409, "接码服务暂未开放。")
	}
	r, e := findHahaRow(ctx, tx, id, true)
	if e != nil {
		return o, e
	}
	if !s.hahaCredentialOK(r) {
		return o, fault.New(409, "接码账户已变化，请联系管理员核对。")
	}
	if r.SupplierOrder == nil || r.State != "waiting" {
		return o, fault.New(409, "当前号码暂不支持更换。")
	}
	now := time.Now().UnixMilli()
	if now < r.ReplaceAvailableAt {
		return o, fault.New(409, "取号满 60 秒后才可更换号码，请稍候。")
	}
	if r.MaxReplaces > 0 && r.ReplaceCount >= r.MaxReplaces {
		return o, fault.New(409, "已达到最大换号次数。")
	}
	lease := security.ID()
	tag, e := tx.Exec(ctx, `UPDATE haha_sms_orders SET lease_token=$1,lease_until=$2,updated_at=$3 WHERE order_id=$4 AND state='waiting' AND lease_until<=$3`, lease, now+30000, now, id)
	if e != nil {
		return o, e
	}
	if tag.RowsAffected() != 1 {
		return o, orders.Conflict()
	}
	if e = tx.Commit(ctx); e != nil {
		return o, e
	}
	callCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	up, received, code, e := s.HahaSMS.Replace(callCtx, *r.SupplierOrder)
	cancel()
	if e != nil {
		cleanup, stop := context.WithTimeout(context.Background(), 3*time.Second)
		_, _ = s.Store.DB.Exec(cleanup, `UPDATE haha_sms_orders SET lease_token=NULL,lease_until=0,updated_at=$1 WHERE order_id=$2 AND lease_token=$3`, time.Now().UnixMilli(), id, lease)
		stop()
		return orders.Order{}, hahaFault(e)
	}
	if up.ReplaceCount <= r.ReplaceCount {
		up.ReplaceCount = r.ReplaceCount + 1
	}
	if received {
		up.SMSCode = code
		up.State = "received"
	}
	tx2, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return orders.Order{}, e
	}
	defer tx2.Rollback(ctx)
	o, e = orders.Get(ctx, tx2, id, nil, true)
	if e != nil {
		return o, e
	}
	r, e = findHahaRow(ctx, tx2, id, true)
	if e != nil {
		return o, e
	}
	if r.LeaseToken == nil || *r.LeaseToken != lease || (r.State != "waiting" && r.State != "acquiring") {
		return o, orders.Conflict()
	}
	updated, state, e := s.hahaApply(ctx, tx2, o, r, up, time.Now().UnixMilli())
	if e != nil {
		return o, e
	}
	if e = tx2.Commit(ctx); e != nil {
		return o, e
	}
	if state == "received" || state == "completed" {
		cleanup, stop := context.WithTimeout(context.Background(), 10*time.Second)
		if s.HahaSMS.Complete(cleanup, *r.SupplierOrder) == nil {
			_, _ = s.Store.DB.Exec(cleanup, `UPDATE haha_sms_orders SET state='completed',updated_at=$1 WHERE order_id=$2 AND state='received'`, time.Now().UnixMilli(), id)
		}
		stop()
	}
	return updated, nil
}

func (s *Service) hahaCancel(ctx context.Context, id string, access *orders.Access, version int64) (orders.Order, error) {
	if s.HahaSMS == nil {
		return orders.Order{}, fault.New(503, "接码服务暂时不可用。")
	}
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return orders.Order{}, e
	}
	defer tx.Rollback(ctx)
	o, e := orders.Get(ctx, tx, id, access, true)
	if e != nil {
		return o, e
	}
	if o.Version != version {
		return o, orders.Conflict()
	}
	if s.kindOf(o) != "haha_sms" || o.Mode != "live" || o.Test != 0 || o.Payment != "paid" || o.Status != "processing" || o.Hold != 0 || o.Refunded != 0 || o.Blocked != 0 {
		return o, fault.New(409, "当前订单状态不支持取消接码。")
	}
	if !s.Enabled(o.Plan) {
		return o, fault.New(409, "接码服务暂未开放。")
	}
	r, e := findHahaRow(ctx, tx, id, true)
	if e != nil {
		return o, e
	}
	if !s.hahaCredentialOK(r) {
		return o, fault.New(409, "接码账户已变化，请联系管理员核对。")
	}
	if r.SupplierOrder == nil || (r.State != "waiting" && r.State != "acquiring") {
		return o, fault.New(409, "当前接码已结束，无法取消。")
	}
	now := time.Now().UnixMilli()
	if now < r.ReplaceAvailableAt {
		return o, fault.New(409, "取号满 60 秒后才可取消接码，请稍候。")
	}
	lease := security.ID()
	tag, e := tx.Exec(ctx, `UPDATE haha_sms_orders SET lease_token=$1,lease_until=$2,updated_at=$3 WHERE order_id=$4 AND state IN ('waiting','acquiring') AND lease_until<=$3`, lease, now+30000, now, id)
	if e != nil {
		return o, e
	}
	if tag.RowsAffected() != 1 {
		return o, orders.Conflict()
	}
	if e = tx.Commit(ctx); e != nil {
		return o, e
	}
	callCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	e = s.HahaSMS.Cancel(callCtx, *r.SupplierOrder)
	cancel()
	if errors.Is(e, ErrHahaConflict) {
		cleanup, stop := context.WithTimeout(context.Background(), 3*time.Second)
		_, _ = s.Store.DB.Exec(cleanup, `UPDATE haha_sms_orders SET lease_token=NULL,lease_until=0,updated_at=$1 WHERE order_id=$2 AND lease_token=$3`, time.Now().UnixMilli(), id, lease)
		stop()
		return orders.Order{}, fault.New(409, "接码状态已变化，请刷新订单。")
	}
	if e != nil && !errors.Is(e, ErrHahaNotFound) {
		cleanup, stop := context.WithTimeout(context.Background(), 3*time.Second)
		_, _ = s.Store.DB.Exec(cleanup, `UPDATE haha_sms_orders SET lease_token=NULL,lease_until=0,updated_at=$1 WHERE order_id=$2 AND lease_token=$3`, time.Now().UnixMilli(), id, lease)
		stop()
		return orders.Order{}, hahaFault(e)
	}
	tx2, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return orders.Order{}, e
	}
	defer tx2.Rollback(ctx)
	o, e = orders.Get(ctx, tx2, id, nil, true)
	if e != nil {
		return o, e
	}
	r, e = findHahaRow(ctx, tx2, id, true)
	if e != nil {
		return o, e
	}
	if r.LeaseToken == nil || *r.LeaseToken != lease || (r.State != "waiting" && r.State != "acquiring") {
		return o, orders.Conflict()
	}
	now = time.Now().UnixMilli()
	if _, e = tx2.Exec(ctx, `UPDATE haha_sms_orders SET state='cancelled',lease_token=NULL,lease_until=0,next_check_at=0,updated_at=$1 WHERE order_id=$2`, now, id); e != nil {
		return o, e
	}
	next := o
	next.Status = "failed"
	outcome := "failed"
	next.Outcome = &outcome
	if next.Started == nil {
		next.Started = &now
	}
	o, e = orders.Change(ctx, tx2, o, next, "customer", "sms-cancelled", "买家取消接码（未收到验证码）")
	if e != nil {
		return o, e
	}
	if e = tx2.Commit(ctx); e != nil {
		return o, e
	}
	return o, nil
}

// hahaApply persists one upstream order snapshot, updating the local order
// state and recording a single audit event when the stage changes.
func (s *Service) hahaApply(ctx context.Context, tx pgx.Tx, o orders.Order, r hahaRow, up HahaOrder, now int64) (orders.Order, string, error) {
	state := "waiting"
	switch up.State {
	case "acquiring":
		state = "acquiring"
	case "waiting_sms":
		state = "waiting"
	case "received":
		state = "received"
	case "completed":
		state = "completed"
	case "cancelled":
		state = "cancelled"
	case "expired":
		state = "expired"
	}
	phone, formatted, country, code := r.Phone, r.FormattedPhone, r.Country, r.SMSCode
	if up.Phone != "" {
		phone = up.Phone
	}
	if up.FormattedPhone != "" {
		formatted = up.FormattedPhone
	}
	if up.CountryName != "" {
		country = up.CountryName
	}
	if up.SMSCode != "" {
		code = up.SMSCode
	}
	if state == "waiting" && phone == "" && formatted == "" {
		// The supplier can report waiting before the number is assigned.
		state = "acquiring"
	}
	received := state == "received" || (state == "completed" && code != "")
	ended := state == "cancelled" || state == "expired" || state == "failed" || (state == "completed" && code == "")
	if state == "received" && code == "" {
		return o, state, errors.New("missing sms code")
	}
	receivedAt := r.ReceivedAt
	actualCost := r.ActualCostCents
	if received {
		if receivedAt == nil {
			receivedAt = &now
		}
		if actualCost == nil {
			cost := r.CostCents
			actualCost = &cost
		}
	}
	replaceAt := up.ReplaceAvailableAt
	if replaceAt <= 0 {
		replaceAt = r.ReplaceAvailableAt
	}
	if replaceAt <= 0 && (state == "waiting" || state == "acquiring") {
		replaceAt = now + 60000
	}
	expiresAt := up.ExpiresAt
	if expiresAt <= 0 {
		expiresAt = r.ExpiresAt
	}
	if expiresAt <= 0 && (state == "waiting" || state == "acquiring") {
		expiresAt = now + 20*60*1000
	}
	maxReplaces := up.MaxReplaces
	if maxReplaces <= 0 {
		maxReplaces = r.MaxReplaces
	}
	replaceCount := max(r.ReplaceCount, up.ReplaceCount)
	nextCheck := int64(0)
	if state == "waiting" || state == "acquiring" {
		nextCheck = now + 3000
	}
	display := formatted
	if display == "" {
		display = phone
	}
	_, e := tx.Exec(ctx, `UPDATE haha_sms_orders SET state=$1,phone=$2,formatted_phone=$3,country=$4,sms_code=$5,sms_count=$6,replace_count=$7,max_replaces=$8,replace_available_at=$9,expires_at=$10,received_at=$11,actual_cost_cents=$12,lease_token=NULL,lease_until=0,next_check_at=$13,updated_at=$14 WHERE order_id=$15`,
		state, phone, formatted, country, code, up.SMSCount, replaceCount, maxReplaces, replaceAt, expiresAt, receivedAt, actualCost, nextCheck, now, o.ID)
	if e != nil {
		return o, state, e
	}
	next := o
	if display != "" {
		next.Phone = &display
	}
	action, note := "", ""
	if received {
		next.Status = "success"
		outcome := "success"
		next.Outcome = &outcome
		if next.Started == nil {
			next.Started = &now
		}
		action, note = "sms-received", "已收到短信验证码"
	} else if ended {
		next.Status = "failed"
		outcome := "failed"
		next.Outcome = &outcome
		if next.Started == nil {
			next.Started = &now
		}
		action, note = "sms-failed", "接码未收到验证码（号码已失效）"
	} else {
		next.Status = "processing"
		if next.Started == nil {
			next.Started = &now
		}
	}
	statusChanged := next.Status != o.Status
	outcomeChanged := (o.Outcome == nil) != (next.Outcome == nil) || (o.Outcome != nil && next.Outcome != nil && *o.Outcome != *next.Outcome)
	phoneChanged := !sameStringPtr(o.Phone, next.Phone)
	if statusChanged || outcomeChanged || phoneChanged {
		if action == "" {
			if statusChanged {
				if display != "" {
					action, note = "sms-acquired", "已分配接码手机号"
				} else {
					action, note = "sms-acquiring", "正在分配接码号码"
				}
			} else {
				action, note = "sms-updated", "接码号码已更新"
			}
		}
		updated, e := orders.Change(ctx, tx, o, next, "system", action, note)
		if e != nil {
			return o, state, e
		}
		return updated, state, nil
	}
	return o, state, nil
}

// hahaSync polls one active supplier order. It is safe to call repeatedly.
func (s *Service) hahaSync(ctx context.Context, id string) error {
	if s.HahaSMS == nil {
		return nil
	}
	tx, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(ctx)
	o, e := orders.Get(ctx, tx, id, nil, true)
	if e != nil {
		return e
	}
	if s.kindOf(o) != "haha_sms" {
		return nil
	}
	r, e := findHahaRow(ctx, tx, id, true)
	if e != nil {
		return e
	}
	if r.State != "acquiring" && r.State != "waiting" || r.SupplierOrder == nil {
		return nil
	}
	if !s.hahaCredentialOK(r) {
		return fault.New(409, "接码账户已变化，请联系管理员核对。")
	}
	now := time.Now().UnixMilli()
	if r.LeaseUntil > now {
		return nil
	}
	lease := security.ID()
	if _, e = tx.Exec(ctx, `UPDATE haha_sms_orders SET lease_token=$1,lease_until=$2,updated_at=$3 WHERE order_id=$4`, lease, now+30000, now, id); e != nil {
		return e
	}
	if e = tx.Commit(ctx); e != nil {
		return e
	}
	callCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	up, e := s.HahaSMS.Order(callCtx, *r.SupplierOrder)
	cancel()
	if e != nil {
		backoff := int64(15000)
		switch {
		case errors.Is(e, ErrHahaRate), errors.Is(e, ErrHahaConflict):
			backoff = 5000
		case errors.Is(e, ErrHahaNotFound):
			backoff = 30000
		}
		at := time.Now().UnixMilli()
		_, _ = s.Store.DB.Exec(ctx, `UPDATE haha_sms_orders SET lease_token=NULL,lease_until=0,next_check_at=$1,updated_at=$2 WHERE order_id=$3 AND lease_token=$4`, at+backoff, at, id, lease)
		return e
	}
	if (up.State == "waiting_sms" || up.State == "acquiring") && r.ExpiresAt > 0 && time.Now().UnixMilli() >= r.ExpiresAt {
		up.State = "expired"
	}
	tx2, e := s.Store.DB.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx2.Rollback(ctx)
	o, e = orders.Get(ctx, tx2, id, nil, true)
	if e != nil {
		return e
	}
	r, e = findHahaRow(ctx, tx2, id, true)
	if e != nil {
		return e
	}
	if r.LeaseToken == nil || *r.LeaseToken != lease || (r.State != "acquiring" && r.State != "waiting") {
		return nil
	}
	_, state, e := s.hahaApply(ctx, tx2, o, r, up, time.Now().UnixMilli())
	if e != nil {
		return e
	}
	if e = tx2.Commit(ctx); e != nil {
		return e
	}
	if state == "received" || state == "completed" {
		cleanup, stop := context.WithTimeout(context.Background(), 10*time.Second)
		if s.HahaSMS.Complete(cleanup, *r.SupplierOrder) == nil {
			_, _ = s.Store.DB.Exec(cleanup, `UPDATE haha_sms_orders SET state='completed',updated_at=$1 WHERE order_id=$2 AND state='received'`, time.Now().UnixMilli(), id)
		}
		stop()
	} else if state == "cancelled" || state == "expired" {
		cleanup, stop := context.WithTimeout(context.Background(), 10*time.Second)
		_ = s.HahaSMS.Cancel(cleanup, *r.SupplierOrder)
		stop()
	}
	return nil
}

// ReconcileHahaSMS polls active SMS orders and releases numbers that no longer
// belong to an eligible order.
func (s *Service) ReconcileHahaSMS(ctx context.Context) error {
	if s.HahaSMS == nil {
		return nil
	}
	now := time.Now().UnixMilli()
	// A process crash during acquire leaves a short-lived requesting lease.
	_, _ = s.Store.DB.Exec(ctx, `UPDATE haha_sms_orders SET state='prepared',lease_token=NULL,lease_until=0,updated_at=$1 WHERE state='requesting' AND lease_until<=$1 AND supplier_order IS NULL`, now)
	rows, e := orders.Rows(ctx, s.Store.DB, `SELECT h.order_id FROM haha_sms_orders h JOIN orders o ON o.id=h.order_id WHERE h.state IN ('acquiring','waiting') AND h.lease_until<=$1 AND h.next_check_at<=$1 AND o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.refund_hold=0 AND o.refunded_cents=0 AND o.redemption_blocked=0 AND o.status='processing' ORDER BY h.updated_at LIMIT 10`, now)
	if e != nil {
		return e
	}
	var first error
	for _, r := range rows {
		if err := s.hahaSync(ctx, r["order_id"].(string)); err != nil && first == nil {
			first = err
		}
	}
	orphans, e := orders.Rows(ctx, s.Store.DB, `SELECT h.order_id,h.supplier_order FROM haha_sms_orders h JOIN orders o ON o.id=h.order_id WHERE h.state IN ('acquiring','waiting') AND h.supplier_order IS NOT NULL AND h.lease_until<=$1 AND (o.mode<>'live' OR o.is_test<>0 OR o.payment_status<>'paid' OR o.refund_hold<>0 OR o.refunded_cents>0 OR o.redemption_blocked<>0 OR o.status NOT IN ('session','processing')) LIMIT 10`, now)
	if e != nil {
		return e
	}
	for _, r := range orphans {
		id, _ := r["order_id"].(string)
		supplierOrder, _ := r["supplier_order"].(string)
		if supplierOrder != "" && identifier.MatchString(supplierOrder) {
			cleanup, stop := context.WithTimeout(ctx, 10*time.Second)
			_ = s.HahaSMS.Cancel(cleanup, supplierOrder)
			stop()
		}
		_, _ = s.Store.DB.Exec(ctx, `UPDATE haha_sms_orders SET state='cancelled',lease_until=0,next_check_at=0,updated_at=$1 WHERE order_id=$2 AND state IN ('acquiring','waiting')`, time.Now().UnixMilli(), id)
	}
	return first
}
