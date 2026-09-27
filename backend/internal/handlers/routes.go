package handlers

import "github.com/gin-gonic/gin"

func (a *API) Register(router *gin.RouterGroup) {
	authentication := router.Group("/auth")
	authentication.POST("/register", a.authLimiter, a.register)
	authentication.POST("/login", a.authLimiter, a.login)
	authentication.POST("/refresh", a.authLimiter, a.refresh)
	authentication.POST("/logout", a.logout)

	authenticated := router.Group("")
	authenticated.Use(a.auth())
	authenticated.GET("/account", a.account)
	authenticated.PATCH("/account", a.updateAccount)
	authenticated.GET("/categories", a.categories)
	authenticated.POST("/categories", a.createCategory)
	authenticated.GET("/categories/:id", a.category)
	authenticated.GET("/categories/:id/deletion-preview", a.categoryDeletionPreview)
	authenticated.PATCH("/categories/:id", a.updateCategory)
	authenticated.DELETE("/categories/:id", a.deleteCategory)
	authenticated.GET("/records", a.records)
	authenticated.POST("/records", a.createRecord)
	authenticated.GET("/records/:id", a.record)
	authenticated.PATCH("/records/:id", a.updateRecord)
	authenticated.DELETE("/records/:id", a.deleteRecord)
	authenticated.GET("/analytics/category-breakdown", a.breakdown)
	authenticated.GET("/analytics/timeseries", a.series)
}
