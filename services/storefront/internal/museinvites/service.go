package museinvites

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgxpool"
	"gptibo/storefront/internal/fault"
)

type Invite struct {
	ID           int64   `json:"id"`
	Code         string  `json:"code"`
	State        string  `json:"state"`
	OrderID      *string `json:"orderId"`
	InviteeEmail *string `json:"inviteeEmail"`
	RewardTokens int64   `json:"rewardTokens"`
	Note         string  `json:"note"`
	CreatedAt    int64   `json:"createdAt"`
	UpdatedAt    int64   `json:"updatedAt"`
}

type Summary struct {
	Total        int64 `json:"total"`
	Available    int64 `json:"available"`
	Assigned     int64 `json:"assigned"`
	Redeemed     int64 `json:"redeemed"`
	Rewarded     int64 `json:"rewarded"`
	Rejected     int64 `json:"rejected"`
	RewardTokens int64 `json:"rewardTokens"`
}

type Service struct{ DB *pgxpool.Pool }

type AddInput struct {
	Code string `json:"code"`
	Note string `json:"note"`
}

type UpdateInput struct {
	State        string  `json:"state"`
	OrderID      *string `json:"orderId"`
	InviteeEmail *string `json:"inviteeEmail"`
	RewardTokens int64   `json:"rewardTokens"`
	Note         string  `json:"note"`
}

func validState(state string) bool {
	switch state {
	case "available", "assigned", "redeemed", "rewarded", "rejected":
		return true
	}
	return false
}

func cleanNote(note string) (string, error) {
	note = strings.TrimSpace(note)
	if utf8.RuneCountInString(note) > 500 {
		return "", fault.New(400, "备注不能超过 500 字。")
	}
	return note, nil
}

func (s *Service) List(ctx context.Context) ([]Invite, Summary, error) {
	rows, err := s.DB.Query(ctx, `SELECT id,code,state,order_id,invitee_email,reward_tokens,note,created_at,updated_at FROM muse_invite_codes ORDER BY updated_at DESC,id DESC LIMIT 500`)
	if err != nil {
		return nil, Summary{}, err
	}
	defer rows.Close()
	items := make([]Invite, 0, 100)
	summary := Summary{}
	for rows.Next() {
		var item Invite
		if err := rows.Scan(&item.ID, &item.Code, &item.State, &item.OrderID, &item.InviteeEmail, &item.RewardTokens, &item.Note, &item.CreatedAt, &item.UpdatedAt); err != nil {
			return nil, Summary{}, err
		}
		items = append(items, item)
		summary.Total++
		summary.RewardTokens += item.RewardTokens
		switch item.State {
		case "available":
			summary.Available++
		case "assigned":
			summary.Assigned++
		case "redeemed":
			summary.Redeemed++
		case "rewarded":
			summary.Rewarded++
		case "rejected":
			summary.Rejected++
		}
	}
	return items, summary, rows.Err()
}

func (s *Service) Add(ctx context.Context, in AddInput) (Invite, error) {
	code := strings.TrimSpace(in.Code)
	if code == "" || utf8.RuneCountInString(code) > 128 {
		return Invite{}, fault.New(400, "邀请码不能为空且不能超过 128 字。")
	}
	note, err := cleanNote(in.Note)
	if err != nil {
		return Invite{}, err
	}
	now := time.Now().Unix()
	var item Invite
	err = s.DB.QueryRow(ctx, `INSERT INTO muse_invite_codes(code,state,note,created_at,updated_at) VALUES($1,'available',$2,$3,$3) RETURNING id,code,state,order_id,invitee_email,reward_tokens,note,created_at,updated_at`, code, note, now).Scan(&item.ID, &item.Code, &item.State, &item.OrderID, &item.InviteeEmail, &item.RewardTokens, &item.Note, &item.CreatedAt, &item.UpdatedAt)
	return item, err
}

func (s *Service) Update(ctx context.Context, id int64, in UpdateInput) (Invite, error) {
	if id <= 0 || !validState(in.State) || in.RewardTokens < 0 {
		return Invite{}, fault.New(400, "邀请记录参数无效。")
	}
	note, err := cleanNote(in.Note)
	if err != nil {
		return Invite{}, err
	}
	var orderID *string
	if in.OrderID != nil {
		value := strings.TrimSpace(*in.OrderID)
		if value != "" {
			orderID = &value
		}
	}
	var email *string
	if in.InviteeEmail != nil {
		value := strings.TrimSpace(*in.InviteeEmail)
		if value != "" {
			email = &value
		}
	}
	var item Invite
	err = s.DB.QueryRow(ctx, `UPDATE muse_invite_codes SET state=$1,order_id=$2,invitee_email=$3,reward_tokens=$4,note=$5,updated_at=$6 WHERE id=$7 RETURNING id,code,state,order_id,invitee_email,reward_tokens,note,created_at,updated_at`, in.State, orderID, email, in.RewardTokens, note, time.Now().Unix(), id).Scan(&item.ID, &item.Code, &item.State, &item.OrderID, &item.InviteeEmail, &item.RewardTokens, &item.Note, &item.CreatedAt, &item.UpdatedAt)
	return item, err
}
