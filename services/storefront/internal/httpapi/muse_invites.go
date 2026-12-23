package httpapi

import (
	"strconv"

	"github.com/gin-gonic/gin"
	"gptibo/storefront/internal/fault"
	"gptibo/storefront/internal/museinvites"
	"gptibo/storefront/internal/store"
)

func registerMuseInvites(admin *gin.RouterGroup, s *store.Store) {
	service := &museinvites.Service{DB: s.DB}
	admin.GET("/muse-invites", func(c *gin.Context) {
		rows, summary, err := service.List(c.Request.Context())
		if err != nil {
			fail(c, err)
			return
		}
		c.JSON(200, gin.H{"rows": rows, "summary": summary})
	})
	admin.POST("/muse-invites", func(c *gin.Context) {
		var in museinvites.AddInput
		if !read(c, &in) {
			return
		}
		item, err := service.Add(c.Request.Context(), in)
		if err != nil {
			fail(c, err)
			return
		}
		c.JSON(200, gin.H{"ok": true, "item": item})
	})
	admin.POST("/muse-invites/*path", func(c *gin.Context) {
		id, err := strconv.ParseInt(c.Param("path"), 10, 64)
		if err != nil || id <= 0 {
			fail(c, fault.New(400, "邀请记录编号无效。"))
			return
		}
		var in museinvites.UpdateInput
		if !read(c, &in) {
			return
		}
		item, err := service.Update(c.Request.Context(), id, in)
		if err != nil {
			fail(c, err)
			return
		}
		c.JSON(200, gin.H{"ok": true, "item": item})
	})
}
