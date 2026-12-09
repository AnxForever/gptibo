package httpapi

import (
	"github.com/gin-gonic/gin"
	"gptibo/storefront/internal/procurement"
)

// Inventory endpoints use the already authenticated admin group and global
// Origin guard. Responses deliberately exclude ciphertext and fingerprints.
func registerInventory(admin *gin.RouterGroup, s *procurement.Service, token func(*gin.Context, string) string) {
	reply := func(c *gin.Context, v any, e error) {
		if e != nil {
			fail(c, e)
			return
		}
		c.JSON(200, v)
	}
	admin.GET("/inventory", func(c *gin.Context) {
		v, e := s.InventoryView(c.Request.Context(), c.Query("plan"))
		reply(c, v, e)
	})
	admin.POST("/inventory", func(c *gin.Context) {
		var in procurement.InventoryImport
		// Fifty 8KB values can double when every byte needs JSON escaping.
		if !readLimit(c, &in, 2<<20) {
			return
		}
		n, e := s.ImportInventory(c.Request.Context(), token(c, "admin"), in)
		reply(c, gin.H{"imported": n}, e)
	})
	admin.POST("/inventory/:id", func(c *gin.Context) {
		var in procurement.InventoryAction
		if !read(c, &in) {
			return
		}
		if e := s.InventoryAct(c.Request.Context(), token(c, "admin"), c.Param("id"), in); e != nil {
			fail(c, e)
			return
		}
		c.JSON(200, gin.H{"ok": true})
	})
}
