package httpapi

import (
	"github.com/gin-gonic/gin"
	"gptibo/storefront/internal/fault"
	"gptibo/storefront/internal/orders"
	"gptibo/storefront/internal/procurement"
	"gptibo/storefront/internal/security"
	"strconv"
)

func registerProcurement(admin *gin.RouterGroup, s *procurement.Service, token func(*gin.Context, string) string) {
	if s == nil {
		return
	}
	reply := func(c *gin.Context, v any, e error) {
		if e != nil {
			fail(c, e)
			return
		}
		c.JSON(200, v)
	}
	admin.GET("/muse_supplier/preflight", func(c *gin.Context) {
		plan := c.DefaultQuery("plan", "muse-1b")
		if len(plan) > 64 {
			fail(c, fault.New(400, "套餐编号无效。"))
			return
		}
		v, e := s.MusePreflight(c.Request.Context(), plan)
		reply(c, v, e)
	})
	admin.GET("/account_supplier", func(c *gin.Context) {
		var goods, ceiling any
		if s.GoodsID > 0 {
			goods = s.GoodsID
		}
		if s.MaxCents > 0 {
			ceiling = s.MaxCents
		}
		c.JSON(200, gin.H{"configured": s.AccountSupplier != nil, "checkoutEnabled": s.Enabled("gmail-account"), "goodsId": goods, "maxCostCents": ceiling})
	})
	admin.GET("/account_supplier/goods", func(c *gin.Context) {
		v, e := s.Goods(c.Request.Context(), page(c), c.DefaultQuery("q", "gmail"), 0)
		reply(c, v, e)
	})
	admin.GET("/account_supplier/goods/:id", func(c *gin.Context) {
		id, e := strconv.ParseInt(c.Param("id"), 10, 64)
		if e != nil || id <= 0 {
			fail(c, fault.New(400, "商品编号无效。"))
			return
		}
		v, e := s.Goods(c.Request.Context(), 1, "", id)
		reply(c, v, e)
	})
	for suffix, kind := range map[string]string{"account_supplier": "gmail", "delivery_supplier": "delivery_supplier", "muse_supplier": "muse_supplier", "canboso": "canboso", "inventory": "inventory", "haha_sms": "haha_sms"} {
		admin.GET("/orders/:id/"+suffix, func(c *gin.Context) { v, e := s.View(c.Request.Context(), kind, c.Param("id")); reply(c, v, e) })
		admin.POST("/orders/:id/"+suffix, func(c *gin.Context) {
			var in procurement.AdminInput
			if !read(c, &in) {
				return
			}
			if e := s.Act(c.Request.Context(), kind, c.Param("id"), token(c, "admin"), in); e != nil {
				fail(c, e)
				return
			}
			v, e := s.View(c.Request.Context(), kind, c.Param("id"))
			reply(c, v, e)
		})
	}
}

// registerSmsActions exposes buyer-triggered steps for live SMS orders. The
// order cookie (and optional customer session) must match the order owner.
func registerSmsActions(group *gin.RouterGroup, s *procurement.Service, token func(*gin.Context, string) string) {
	if s == nil {
		return
	}
	group.POST("/orders/:id/sms-actions", func(c *gin.Context) {
		value := token(c, "buyer")
		if !security.ValidToken(value) {
			fail(c, fault.New(401, "请先建立浏览器订单会话。"))
			return
		}
		access := &orders.Access{OwnerHash: buyerHash(c, value), ClientIP: trafficIP(c.ClientIP())}
		if s.Auth != nil {
			if p, e := s.Auth.Require(c.Request.Context(), s.Store.DB, "customer", token(c, "customer")); e == nil {
				access.Email = p.Subject
			} else if fault.Status(e) != 401 {
				fail(c, e)
				return
			}
		}
		if s.Auth != nil {
			if e := s.Auth.Limit(c.Request.Context(), "sms-action:"+access.OwnerHash, 30, 60); e != nil {
				fail(c, e)
				return
			}
		}
		var in procurement.SmsActionInput
		if !read(c, &in) {
			return
		}
		o, e := s.SmsAction(c.Request.Context(), c.Param("id"), access, in)
		if e != nil {
			fail(c, e)
			return
		}
		v, e := (orders.Service{Store: s.Store}).View(c.Request.Context(), s.Store.DB, o, false)
		if e != nil {
			fail(c, e)
			return
		}
		c.JSON(200, gin.H{"order": v})
	})
}
