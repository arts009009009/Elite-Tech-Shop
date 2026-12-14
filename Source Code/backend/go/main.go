package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
)

type Product struct {
	ID          int               `json:"id"`
	Name        string            `json:"name"`
	Price       float64           `json:"price"`
	Currency    string            `json:"currency"`
	Category    string            `json:"category"`
	Description map[string]string `json:"description"`
	Image       string            `json:"image"`
	Images      []string          `json:"images"`
	Rating      float64           `json:"rating"`
	Reviews     int               `json:"reviews"`
	InStock     bool              `json:"in_stock"`
	Featured    bool              `json:"featured"`
	Tags        []string          `json:"tags"`
	Specs       map[string]string `json:"specs"`
}

type CartItem struct {
	ProductID int     `json:"product_id"`
	Quantity  int     `json:"quantity"`
	Price     float64 `json:"price"`
	Name      string  `json:"name"`
	Image     string  `json:"image"`
	Currency  string  `json:"currency"`
}

type Order struct {
	ID             string        `json:"id"`
	Items          []CartItem    `json:"items"`
	Total          float64       `json:"total"`
	Currency       string        `json:"currency"`
	Status         string        `json:"status"`
	PaymentID      string        `json:"payment_id,omitempty"`
	DiscountCode   string        `json:"discount_code,omitempty"`
	CreatedAt      string        `json:"created_at"`
	Username       string        `json:"username"`
	StatusHistory  []StatusEvent `json:"status_history,omitempty"`
	PointsRedeemed int           `json:"points_redeemed,omitempty"`
	PointsEarned   int           `json:"points_earned,omitempty"`
}

// StatusEvent is one entry in an order's tracking timeline.
type StatusEvent struct {
	Status string `json:"status"`
	At     string `json:"at"`
}

var orderStatuses = []string{"pending", "processing", "paid", "shipped", "in transit", "delivered", "cancelled", "payment_failed"}

// PointsPerCurrencyUnit is the loyalty redemption rate: 100 points = 1 unit
// of order currency (USD) off the total.
const PointsPerCurrencyUnit = 100

type Question struct {
	ID         int    `json:"id"`
	ProductID  int    `json:"product_id"`
	Username   string `json:"username"`
	Question   string `json:"question"`
	Answer     string `json:"answer,omitempty"`
	AnsweredBy string `json:"answered_by,omitempty"`
	CreatedAt  string `json:"created_at"`
	AnsweredAt string `json:"answered_at,omitempty"`
}

type Review struct {
	ID        int    `json:"id"`
	ProductID int    `json:"product_id"`
	Username  string `json:"username"`
	Rating    int    `json:"rating"`
	Comment   string `json:"comment"`
	CreatedAt string `json:"created_at"`
}

type RewardData struct {
	Points   int             `json:"points"`
	Lifetime int             `json:"lifetime"`
	Redeemed map[string]bool `json:"redeemed"`
}

type DiscountCode struct {
	Code      string  `json:"code"`
	Percent   float64 `json:"percent"`
	MaxUses   int     `json:"max_uses"`
	Used      int     `json:"used"`
	ExpiresAt string  `json:"expires_at"`
}

type User struct {
	Username     string `json:"username"`
	Email        string `json:"email"`
	PasswordHash string `json:"-"`
	Role         string `json:"role"`
}

type Session struct {
	Token    string `json:"token"`
	Username string `json:"username"`
	Expires  int64  `json:"expires"`
}

type Store struct {
	mu             sync.RWMutex
	Products       []Product               `json:"products"`
	Carts          map[string][]CartItem   `json:"carts"`
	Wishlists      map[string][]int        `json:"wishlists"`
	Orders         []Order                 `json:"orders"`
	Reviews        []Review                `json:"reviews"`
	Rewards        map[string]*RewardData  `json:"rewards"`
	Discounts      []DiscountCode          `json:"discounts"`
	Users          []User                  `json:"users"`
	Sessions       map[string]*Session     `json:"sessions"`
	Profiles       map[string]*UserProfile `json:"profiles"`
	Questions      []Question              `json:"questions"`
	NextReviewID   int                     `json:"next_review_id"`
	NextQuestionID int                     `json:"next_question_id"`

	// Index maps for O(1) lookups
	UsersByUsername    map[string]int   // username -> index in Users
	OrdersByUsername   map[string][]int // username -> indices in Orders
	ReviewsByProduct   map[int][]int    // product_id -> indices in Reviews
	QuestionsByProduct map[int][]int    // product_id -> indices in Questions
}

var store = &Store{
	Carts:              make(map[string][]CartItem),
	Wishlists:          make(map[string][]int),
	Rewards:            make(map[string]*RewardData),
	Sessions:           make(map[string]*Session),
	Profiles:           make(map[string]*UserProfile),
	UsersByUsername:    map[string]int{"admin": 0},
	OrdersByUsername:   make(map[string][]int),
	ReviewsByProduct:   make(map[int][]int),
	QuestionsByProduct: make(map[int][]int),
	Users: []User{
		{Username: "admin", Email: "admin@elite.shop", PasswordHash: hashPassword("admin"), Role: "admin"},
	},
	Discounts: []DiscountCode{
		{Code: "WELCOME10", Percent: 10, MaxUses: 100, ExpiresAt: "2026-12-31"},
		{Code: "ELITE20", Percent: 20, MaxUses: 50, ExpiresAt: "2026-12-31"},
		{Code: "SAVE5", Percent: 5, MaxUses: 999, ExpiresAt: "2027-12-31"},
	},
	NextReviewID:   1,
	NextQuestionID: 1,
}

func init() {
	adminPass := os.Getenv("ADMIN_PASSWORD")
	if adminPass == "" {
		adminPass = "admin"
		log.Printf("[WARN] No ADMIN_PASSWORD env var set, using default password. Set ADMIN_PASSWORD in production!")
	}
	store.Users[0].PasswordHash = hashPassword(adminPass)
	if store.Users[0].PasswordHash == "" {
		log.Fatalf("[FATAL] could not hash admin password: bcrypt failure")
	}
}

func hashPassword(password string) string {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		// Never fall back to the plaintext password; callers must treat "" as failure.
		log.Printf("[ERROR] bcrypt failed: %v", err)
		return ""
	}
	return string(hash)
}

func checkPassword(hashedPassword, password string) bool {
	err := bcrypt.CompareHashAndPassword([]byte(hashedPassword), []byte(password))
	return err == nil
}

func generateToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func generateOrderID() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "ORD-" + hex.EncodeToString(b), nil
}

var allowedOrigins = map[string]bool{
	"http://localhost:3000":   true,
	"http://localhost:3001":   true,
	"https://elite-tech.shop": true,
}

func getCors(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if origin != "" && allowedOrigins[origin] {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		w.Header().Set("Access-Control-Allow-Credentials", "true")
	}
}

func jsonResponse(w http.ResponseWriter, data interface{}, status int) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}

func errorResponse(w http.ResponseWriter, msg string, status int) {
	jsonResponse(w, map[string]string{"error": msg}, status)
}

// round2 rounds a money amount to 2 decimal places.
func round2(f float64) float64 {
	return math.Round(f*100) / 100
}

var guestIDRe = regexp.MustCompile(`^[a-f0-9-]{8,64}$`)

// getSessionUsername returns the authenticated session username, or "" if the
// request has no valid session.
func getSessionUsername(r *http.Request) string {
	cookie, err := r.Cookie("session_token")
	if err != nil || cookie.Value == "" {
		cookie, err = r.Cookie("user_session")
	}
	if err != nil {
		return ""
	}
	store.mu.RLock()
	defer store.mu.RUnlock()
	sess, ok := store.Sessions[cookie.Value]
	if !ok || time.Now().Unix() > sess.Expires {
		return ""
	}
	return sess.Username
}

// getUsername returns the session username when present; otherwise it derives a
// per-visitor guest identity from the X-Guest-Id header or the guest_id cookie
// (set by the Next.js server actions and forwarded by the browser on
// same-host cross-port requests) so that anonymous visitors do not share
// cart/wishlist/order state.
func getUsername(r *http.Request) string {
	if u := getSessionUsername(r); u != "" {
		return u
	}
	if id := r.Header.Get("X-Guest-Id"); guestIDRe.MatchString(id) {
		return "guest:" + id
	}
	if cookie, err := r.Cookie("guest_id"); err == nil && guestIDRe.MatchString(cookie.Value) {
		return "guest:" + cookie.Value
	}
	return "guest"
}

func isAdminUser(username string) bool {
	store.mu.RLock()
	defer store.mu.RUnlock()
	idx, ok := store.UsersByUsername[username]
	return ok && store.Users[idx].Role == "admin"
}

// rebuildOrderIndex rebuilds the username -> order indices map after any
// mutation of store.Orders. Must be called with store.mu held for writing.
func rebuildOrderIndex() {
	store.OrdersByUsername = make(map[string][]int)
	for i, o := range store.Orders {
		store.OrdersByUsername[o.Username] = append(store.OrdersByUsername[o.Username], i)
	}
}

// mergeGuestData moves an anonymous visitor's cart, wishlist, orders and
// reward points into a registered account at signup. Must be called with
// store.mu held for writing.
func mergeGuestData(username, guestKey string) {
	if cart := store.Carts[guestKey]; len(cart) > 0 {
		merged := store.Carts[username]
		for _, gi := range cart {
			found := false
			for i := range merged {
				if merged[i].ProductID == gi.ProductID {
					merged[i].Quantity += gi.Quantity
					found = true
					break
				}
			}
			if !found {
				merged = append(merged, gi)
			}
		}
		store.Carts[username] = merged
		delete(store.Carts, guestKey)
	}
	if wl := store.Wishlists[guestKey]; len(wl) > 0 {
		existing := store.Wishlists[username]
		seen := make(map[int]bool, len(existing))
		for _, id := range existing {
			seen[id] = true
		}
		for _, id := range wl {
			if !seen[id] {
				existing = append(existing, id)
			}
		}
		store.Wishlists[username] = existing
		delete(store.Wishlists, guestKey)
	}
	if indices, ok := store.OrdersByUsername[guestKey]; ok {
		for _, idx := range indices {
			if idx < len(store.Orders) {
				store.Orders[idx].Username = username
			}
		}
		delete(store.OrdersByUsername, guestKey)
		rebuildOrderIndex()
	}
	if guestReward := store.Rewards[guestKey]; guestReward != nil && (guestReward.Points > 0 || guestReward.Lifetime > 0) {
		if store.Rewards[username] == nil {
			store.Rewards[username] = &RewardData{Points: 0, Lifetime: 0, Redeemed: make(map[string]bool)}
		}
		store.Rewards[username].Points += guestReward.Points
		store.Rewards[username].Lifetime += guestReward.Lifetime
		delete(store.Rewards, guestKey)
	}
}

func handleSignup(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "POST" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	var req struct {
		Username string `json:"username"`
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}
	if req.Username == "" || req.Password == "" {
		errorResponse(w, "username and password required", 400)
		return
	}

	// Cheap existence check first (read lock only).
	store.mu.RLock()
	_, exists := store.UsersByUsername[req.Username]
	store.mu.RUnlock()
	if exists {
		errorResponse(w, "username already exists", 409)
		return
	}

	// bcrypt is expensive; never run it while holding the global store lock.
	hash := hashPassword(req.Password)
	if hash == "" {
		errorResponse(w, "could not process password", 500)
		return
	}
	token, err := generateToken()
	if err != nil {
		log.Printf("[ERROR] token generation failed: %v", err)
		errorResponse(w, "could not generate token", 500)
		return
	}

	store.mu.Lock()
	// Re-check under the write lock to avoid a TOCTOU duplicate.
	if _, exists := store.UsersByUsername[req.Username]; exists {
		store.mu.Unlock()
		errorResponse(w, "username already exists", 409)
		return
	}

	idx := len(store.Users)
	store.Users = append(store.Users, User{
		Username:     req.Username,
		Email:        req.Email,
		PasswordHash: hash,
		Role:         "user",
	})
	store.UsersByUsername[req.Username] = idx

	store.Sessions[token] = &Session{
		Token:    token,
		Username: req.Username,
		Expires:  time.Now().Add(7 * 24 * time.Hour).Unix(),
	}

	store.Wishlists[req.Username] = []int{}
	store.Rewards[req.Username] = &RewardData{Points: 0, Lifetime: 0, Redeemed: make(map[string]bool)}
	// Guest checkout merge: if the signup carries the browser's guest_id,
	// fold the anonymous visitor's cart, wishlist, orders and reward points
	// into the freshly created account.
	if cookie, err := r.Cookie("guest_id"); err == nil && guestIDRe.MatchString(cookie.Value) {
		mergeGuestData(req.Username, "guest:"+cookie.Value)
	}
	store.mu.Unlock()

	http.SetCookie(w, &http.Cookie{
		Name:     "session_token",
		Value:    token,
		Path:     "/",
		MaxAge:   7 * 24 * 3600,
		HttpOnly: true,
		Secure:   true,
		SameSite: http.SameSiteLaxMode,
	})

	jsonResponse(w, map[string]interface{}{
		"token":    token,
		"username": req.Username,
		"role":     "user",
	}, 200)
}

func handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "POST" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	var req struct {
		Username string `json:"username"`
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}

	username := req.Username
	if username == "" && req.Email != "" {
		username = req.Email
	}

	// Look the user up under a read lock, then run bcrypt without any lock held.
	store.mu.RLock()
	var u User
	found := false
	if idx, ok := store.UsersByUsername[username]; ok {
		u = store.Users[idx]
		found = true
	}
	store.mu.RUnlock()

	if found && checkPassword(u.PasswordHash, req.Password) {
		token, err := generateToken()
		if err != nil {
			log.Printf("[ERROR] token generation failed: %v", err)
			errorResponse(w, "could not generate token", 500)
			return
		}

		store.mu.Lock()
		store.Sessions[token] = &Session{
			Token:    token,
			Username: u.Username,
			Expires:  time.Now().Add(7 * 24 * time.Hour).Unix(),
		}
		store.mu.Unlock()

		http.SetCookie(w, &http.Cookie{
			Name:     "session_token",
			Value:    token,
			Path:     "/",
			MaxAge:   7 * 24 * 3600,
			HttpOnly: true,
			Secure:   true,
			SameSite: http.SameSiteLaxMode,
		})

		jsonResponse(w, map[string]interface{}{
			"token":    token,
			"username": u.Username,
			"email":    u.Email,
			"role":     u.Role,
		}, 200)
		return
	}
	errorResponse(w, "invalid credentials", 401)
}

func handleLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	// Accept both cookie names: signup/login set "session_token" on the Go
	// origin, while the Next.js proxy relays the token as "user_session".
	var token string
	if cookie, err := r.Cookie("session_token"); err == nil {
		token = cookie.Value
	} else if cookie, err := r.Cookie("user_session"); err == nil {
		token = cookie.Value
	}
	if token != "" {
		store.mu.Lock()
		delete(store.Sessions, token)
		store.mu.Unlock()
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "session_token",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   true,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     "user_session",
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   true,
	})
	jsonResponse(w, map[string]string{"status": "ok"}, 200)
}

func handleSendPassword(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "POST" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	var req struct {
		Email string `json:"email"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}

	// Password reset mail is not implemented in the Go service; the frontend
	// proxies this path to the Java service.
	errorResponse(w, "not implemented", 501)
}

func handleMe(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "not logged in", 401)
		return
	}
	store.mu.RLock()
	defer store.mu.RUnlock()
	if idx, ok := store.UsersByUsername[username]; ok {
		u := store.Users[idx]
		jsonResponse(w, map[string]interface{}{
			"username": u.Username,
			"email":    u.Email,
			"role":     u.Role,
		}, 200)
		return
	}
	errorResponse(w, "user not found", 404)
}

// --- CART HANDLERS ---

func handleCart(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getUsername(r)

	switch r.Method {
	case "GET":
		store.mu.RLock()
		cart := append([]CartItem(nil), store.Carts[username]...)
		store.mu.RUnlock()
		if cart == nil {
			cart = []CartItem{}
		}
		jsonResponse(w, cart, 200)

	case "POST":
		var item CartItem
		if err := json.NewDecoder(r.Body).Decode(&item); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		store.mu.Lock()
		cart := store.Carts[username]
		found := false
		for i, c := range cart {
			if c.ProductID == item.ProductID {
				cart[i].Quantity += item.Quantity
				if cart[i].Quantity <= 0 {
					cart = append(cart[:i], cart[i+1:]...)
				}
				found = true
				break
			}
		}
		if !found && item.Quantity > 0 {
			cart = append(cart, item)
		}
		store.Carts[username] = cart
		out := append([]CartItem(nil), cart...)
		store.mu.Unlock()
		jsonResponse(w, out, 200)

	case "DELETE":
		store.mu.Lock()
		store.Carts[username] = []CartItem{}
		store.mu.Unlock()
		jsonResponse(w, []CartItem{}, 200)

	default:
		errorResponse(w, "method not allowed", 405)
	}
}

func handleCartItem(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getUsername(r)

	parts := strings.Split(r.URL.Path, "/")
	if len(parts) < 4 {
		errorResponse(w, "bad path", 400)
		return
	}
	productID, err := strconv.Atoi(parts[3])
	if err != nil {
		errorResponse(w, "invalid product id", 400)
		return
	}

	switch r.Method {
	case "PUT":
		var req struct {
			Quantity int `json:"quantity"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		store.mu.Lock()
		cart := store.Carts[username]
		for i, c := range cart {
			if c.ProductID == productID {
				if req.Quantity <= 0 {
					cart = append(cart[:i], cart[i+1:]...)
				} else {
					cart[i].Quantity = req.Quantity
				}
				break
			}
		}
		store.Carts[username] = cart
		out := append([]CartItem(nil), cart...)
		store.mu.Unlock()
		jsonResponse(w, out, 200)

	case "DELETE":
		store.mu.Lock()
		cart := store.Carts[username]
		for i, c := range cart {
			if c.ProductID == productID {
				cart = append(cart[:i], cart[i+1:]...)
				break
			}
		}
		store.Carts[username] = cart
		out := append([]CartItem(nil), cart...)
		store.mu.Unlock()
		jsonResponse(w, out, 200)

	default:
		errorResponse(w, "method not allowed", 405)
	}
}

// --- WISHLIST HANDLERS ---

func handleWishlist(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getUsername(r)

	switch r.Method {
	case "GET":
		store.mu.RLock()
		wl := append([]int(nil), store.Wishlists[username]...)
		store.mu.RUnlock()
		if wl == nil {
			wl = []int{}
		}
		jsonResponse(w, wl, 200)

	case "POST":
		var req struct {
			ProductID int `json:"product_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		if req.ProductID <= 0 {
			errorResponse(w, "invalid product id", 400)
			return
		}
		store.mu.Lock()
		wl := store.Wishlists[username]
		found := false
		for _, id := range wl {
			if id == req.ProductID {
				found = true
				break
			}
		}
		if !found {
			wl = append(wl, req.ProductID)
			store.Wishlists[username] = wl
		}
		out := append([]int(nil), wl...)
		store.mu.Unlock()
		jsonResponse(w, out, 200)

	case "DELETE":
		store.mu.Lock()
		store.Wishlists[username] = []int{}
		store.mu.Unlock()
		jsonResponse(w, []int{}, 200)

	default:
		errorResponse(w, "method not allowed", 405)
	}
}

func handleWishlistItem(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getUsername(r)

	parts := strings.Split(r.URL.Path, "/")
	if len(parts) < 4 {
		errorResponse(w, "bad path", 400)
		return
	}
	productID, err := strconv.Atoi(parts[3])
	if err != nil {
		errorResponse(w, "invalid product id", 400)
		return
	}

	if r.Method != "DELETE" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	store.mu.Lock()
	wl := store.Wishlists[username]
	for i, id := range wl {
		if id == productID {
			wl = append(wl[:i], wl[i+1:]...)
			break
		}
	}
	store.Wishlists[username] = wl
	out := append([]int(nil), wl...)
	store.mu.Unlock()
	jsonResponse(w, out, 200)
}

// --- ORDER HANDLERS ---

func handleOrders(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	// Authenticated users order under their account; anonymous visitors may
	// check out as guests when they carry a valid per-browser guest identity.
	username := getSessionUsername(r)
	isGuest := false
	if username == "" {
		username = getUsername(r)
		if username == "guest" {
			errorResponse(w, "unauthorized", 401)
			return
		}
		isGuest = true
	}

	switch r.Method {
	case "GET":
		store.mu.RLock()
		var userOrders []Order
		if indices, ok := store.OrdersByUsername[username]; ok {
			userOrders = make([]Order, 0, len(indices))
			for _, idx := range indices {
				if idx < len(store.Orders) {
					userOrders = append(userOrders, store.Orders[idx])
				}
			}
		}
		store.mu.RUnlock()
		if userOrders == nil {
			userOrders = []Order{}
		}
		jsonResponse(w, userOrders, 200)

	case "POST":
		var req struct {
			Items          []CartItem `json:"items"`
			Total          float64    `json:"total"`
			DiscountCode   string     `json:"discount_code"`
			PointsToRedeem int        `json:"points_to_redeem"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		if len(req.Items) == 0 {
			errorResponse(w, "items required", 400)
			return
		}

		// Server-side price recompute: the client total is never trusted.
		store.mu.RLock()
		priceByID := make(map[int]Product, len(store.Products))
		for _, p := range store.Products {
			priceByID[p.ID] = p
		}
		items := make([]CartItem, 0, len(req.Items))
		var total float64
		currency := ""
		invalidPrice := false
		for _, it := range req.Items {
			if it.Quantity < 1 {
				it.Quantity = 1
			}
			if it.Quantity > 999 {
				it.Quantity = 999
			}
			if p, ok := priceByID[it.ProductID]; ok {
				it.Price = p.Price
				if it.Name == "" {
					it.Name = p.Name
				}
				if it.Image == "" {
					it.Image = p.Image
				}
				if p.Currency != "" {
					it.Currency = p.Currency
				}
			} else if math.IsNaN(it.Price) || math.IsInf(it.Price, 0) || it.Price < 0 {
				// Unknown product: accept the client price only if it is finite and >= 0.
				invalidPrice = true
				break
			}
			total += it.Price * float64(it.Quantity)
			if currency == "" && it.Currency != "" {
				currency = it.Currency
			}
			items = append(items, it)
		}
		store.mu.RUnlock()
		if invalidPrice {
			errorResponse(w, "invalid item price", 400)
			return
		}
		if currency == "" {
			currency = "USD"
		}
		total = round2(total)
		if round2(req.Total) != total {
			log.Printf("[ORDERS] client total %.2f != server-computed %.2f for user=%s (client total ignored)", req.Total, total, username)
		}

		// Optional discount code: validated server-side and applied to the
		// server-computed total. The client can never set amounts.
		discountCode := ""
		discountIdx := -1
		if req.DiscountCode != "" {
			store.mu.RLock()
			idx, ok := findDiscount(req.DiscountCode)
			reason := "invalid discount code"
			if ok {
				reason = discountInvalidReason(store.Discounts[idx])
			}
			if !ok || reason != "" {
				store.mu.RUnlock()
				errorResponse(w, reason, 400)
				return
			}
			discountIdx = idx
			discountCode = store.Discounts[idx].Code
			total = round2(total * (1 - store.Discounts[idx].Percent/100))
			store.mu.RUnlock()
		}

		// Optional loyalty points redemption: 100 points = 1 currency unit.
		// Guests have no rewards balance, so redemption is ignored for them.
		pointsRedeemed := 0
		pointsEarned := 0
		if !isGuest && req.PointsToRedeem > 0 {
			store.mu.RLock()
			reward := store.Rewards[username]
			balance := 0
			if reward != nil {
				balance = reward.Points
			}
			store.mu.RUnlock()
			maxRedeemable := int(total * PointsPerCurrencyUnit)
			pointsRedeemed = req.PointsToRedeem
			if pointsRedeemed > maxRedeemable {
				pointsRedeemed = maxRedeemable
			}
			if pointsRedeemed > balance {
				errorResponse(w, "insufficient points", 400)
				return
			}
			total = round2(total - float64(pointsRedeemed)/PointsPerCurrencyUnit)
		}

		orderID, err := generateOrderID()
		if err != nil {
			log.Printf("[ERROR] order id generation failed: %v", err)
			errorResponse(w, "could not generate order id", 500)
			return
		}
		now := time.Now().Format(time.RFC3339)
		order := Order{
			ID:             orderID,
			Items:          items,
			Total:          total,
			Currency:       currency,
			Status:         "processing",
			DiscountCode:   discountCode,
			CreatedAt:      now,
			Username:       username,
			StatusHistory:  []StatusEvent{{Status: "processing", At: now}},
			PointsRedeemed: pointsRedeemed,
		}
		points := int(total)
		pointsEarned = points

		store.mu.Lock()
		store.Orders = append(store.Orders, order)
		if discountIdx >= 0 {
			store.Discounts[discountIdx].Used++
		}
		rebuildOrderIndex()
		store.Carts[username] = []CartItem{}
		if !isGuest {
			if store.Rewards[username] == nil {
				store.Rewards[username] = &RewardData{Points: 0, Lifetime: 0, Redeemed: make(map[string]bool)}
			}
			store.Rewards[username].Points += points - pointsRedeemed
			store.Rewards[username].Lifetime += points
		}
		store.mu.Unlock()

		order.PointsEarned = pointsEarned
		jsonResponse(w, order, 201)

	default:
		errorResponse(w, "method not allowed", 405)
	}
}

func handleOrderItem(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}
	isAdmin := isAdminUser(username)

	parts := strings.Split(r.URL.Path, "/")
	if len(parts) < 4 {
		errorResponse(w, "bad path", 400)
		return
	}
	orderID := parts[3]

	switch r.Method {
	case "GET":
		store.mu.RLock()
		var found *Order
		for i := range store.Orders {
			o := &store.Orders[i]
			if o.ID == orderID && (o.Username == username || isAdmin) {
				cp := *o
				found = &cp
				break
			}
		}
		store.mu.RUnlock()
		if found == nil {
			errorResponse(w, "order not found", 404)
			return
		}
		jsonResponse(w, found, 200)

	case "PUT":
		var req struct {
			Status    string `json:"status"`
			PaymentID string `json:"payment_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		valid := false
		for _, s := range orderStatuses {
			if s == req.Status {
				valid = true
				break
			}
		}
		if !valid {
			errorResponse(w, "invalid status", 400)
			return
		}
		store.mu.Lock()
		var found *Order
		for i := range store.Orders {
			o := &store.Orders[i]
			if o.ID == orderID && (o.Username == username || isAdmin) {
				o.Status = req.Status
				if req.PaymentID != "" {
					o.PaymentID = req.PaymentID
				}
				o.StatusHistory = append(o.StatusHistory, StatusEvent{
					Status: req.Status,
					At:     time.Now().Format(time.RFC3339),
				})
				cp := *o
				found = &cp
				break
			}
		}
		store.mu.Unlock()
		if found == nil {
			errorResponse(w, "order not found", 404)
			return
		}
		jsonResponse(w, found, 200)

	case "DELETE":
		store.mu.Lock()
		for i, o := range store.Orders {
			if o.ID == orderID && o.Username == username {
				store.Orders = append(store.Orders[:i], store.Orders[i+1:]...)
				rebuildOrderIndex()
				break
			}
		}
		store.mu.Unlock()
		jsonResponse(w, map[string]string{"status": "cancelled"}, 200)

	default:
		errorResponse(w, "method not allowed", 405)
	}
}

// --- REVIEW HANDLERS ---

func handleReviews(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)

	switch r.Method {
	case "GET":
		productID := r.URL.Query().Get("product_id")
		store.mu.RLock()
		var reviews []Review
		if productID != "" {
			pid, err := strconv.Atoi(productID)
			if err == nil {
				if indices, ok := store.ReviewsByProduct[pid]; ok {
					reviews = make([]Review, 0, len(indices))
					for _, idx := range indices {
						if idx < len(store.Reviews) {
							reviews = append(reviews, store.Reviews[idx])
						}
					}
				}
			}
		} else {
			reviews = make([]Review, len(store.Reviews))
			copy(reviews, store.Reviews)
		}
		store.mu.RUnlock()
		if reviews == nil {
			reviews = []Review{}
		}
		jsonResponse(w, reviews, 200)

	case "POST":
		username := getSessionUsername(r)
		if username == "" {
			errorResponse(w, "unauthorized", 401)
			return
		}

		var req struct {
			ProductID int    `json:"product_id"`
			Rating    int    `json:"rating"`
			Comment   string `json:"comment"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		if req.ProductID <= 0 {
			errorResponse(w, "invalid product id", 400)
			return
		}
		if req.Rating < 1 || req.Rating > 5 {
			errorResponse(w, "rating must be 1-5", 400)
			return
		}
		if len(req.Comment) > 1000 {
			// Truncate on a rune boundary so we never split a UTF-8 sequence.
			cut := 1000
			for cut > 0 && !utf8.RuneStart(req.Comment[cut]) {
				cut--
			}
			req.Comment = req.Comment[:cut]
		}
		store.mu.Lock()
		revIdx := len(store.Reviews)
		rev := Review{
			ID:        store.NextReviewID,
			ProductID: req.ProductID,
			Username:  username,
			Rating:    req.Rating,
			Comment:   req.Comment,
			CreatedAt: time.Now().Format(time.RFC3339),
		}
		store.Reviews = append(store.Reviews, rev)
		store.ReviewsByProduct[req.ProductID] = append(store.ReviewsByProduct[req.ProductID], revIdx)
		store.NextReviewID++
		store.mu.Unlock()
		jsonResponse(w, rev, 201)

	default:
		errorResponse(w, "method not allowed", 405)
	}
}

// --- QUESTION & ANSWER HANDLERS ---

// maxQuestionLen bounds a customer question (rune-safe truncation happens on
// the answer side only; questions are rejected outright when too long).
const maxQuestionLen = 500

func handleQuestions(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)

	switch r.Method {
	case "GET":
		productID := r.URL.Query().Get("product_id")
		store.mu.RLock()
		var questions []Question
		if productID != "" {
			pid, err := strconv.Atoi(productID)
			if err == nil {
				if indices, ok := store.QuestionsByProduct[pid]; ok {
					questions = make([]Question, 0, len(indices))
					for _, idx := range indices {
						if idx < len(store.Questions) {
							questions = append(questions, store.Questions[idx])
						}
					}
				}
			}
		} else {
			questions = make([]Question, len(store.Questions))
			copy(questions, store.Questions)
		}
		store.mu.RUnlock()
		if questions == nil {
			questions = []Question{}
		}
		jsonResponse(w, questions, 200)

	case "POST":
		username := getUsername(r)
		if username == "guest" {
			errorResponse(w, "unauthorized", 401)
			return
		}

		var req struct {
			ProductID int    `json:"product_id"`
			Question  string `json:"question"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		if req.ProductID <= 0 {
			errorResponse(w, "invalid product id", 400)
			return
		}
		req.Question = strings.TrimSpace(req.Question)
		if req.Question == "" {
			errorResponse(w, "question required", 400)
			return
		}
		if utf8.RuneCountInString(req.Question) > maxQuestionLen {
			errorResponse(w, "question too long", 400)
			return
		}

		store.mu.Lock()
		qIdx := len(store.Questions)
		q := Question{
			ID:        store.NextQuestionID,
			ProductID: req.ProductID,
			Username:  username,
			Question:  req.Question,
			CreatedAt: time.Now().Format(time.RFC3339),
		}
		store.Questions = append(store.Questions, q)
		store.QuestionsByProduct[req.ProductID] = append(store.QuestionsByProduct[req.ProductID], qIdx)
		store.NextQuestionID++
		store.mu.Unlock()
		jsonResponse(w, q, 201)

	default:
		errorResponse(w, "method not allowed", 405)
	}
}

func handleQuestionItem(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "PUT" {
		errorResponse(w, "method not allowed", 405)
		return
	}
	username := getSessionUsername(r)
	if username == "" || !isAdminUser(username) {
		errorResponse(w, "forbidden", 403)
		return
	}

	parts := strings.Split(r.URL.Path, "/")
	if len(parts) < 4 {
		errorResponse(w, "bad path", 400)
		return
	}
	questionID, err := strconv.Atoi(parts[3])
	if err != nil {
		errorResponse(w, "invalid question id", 400)
		return
	}

	var req struct {
		Answer string `json:"answer"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}
	req.Answer = strings.TrimSpace(req.Answer)
	if req.Answer == "" {
		errorResponse(w, "answer required", 400)
		return
	}
	if utf8.RuneCountInString(req.Answer) > maxQuestionLen {
		errorResponse(w, "answer too long", 400)
		return
	}

	store.mu.Lock()
	var found *Question
	for i := range store.Questions {
		if store.Questions[i].ID == questionID {
			store.Questions[i].Answer = req.Answer
			store.Questions[i].AnsweredBy = username
			store.Questions[i].AnsweredAt = time.Now().Format(time.RFC3339)
			cp := store.Questions[i]
			found = &cp
			break
		}
	}
	store.mu.Unlock()
	if found == nil {
		errorResponse(w, "question not found", 404)
		return
	}
	jsonResponse(w, found, 200)
}

// --- REWARDS HANDLERS ---

// perkCosts is the server-side reward perk registry. The client-supplied cost
// is never trusted.
var perkCosts = map[string]int{
	"free_shipping":  200,
	"discount_10":    500,
	"discount_20":    1000,
	"exclusive_item": 2500,
	"vip_access":     5000,
	"free_return":    350,
}

// snapshotRewards deep-copies reward data (bounded to known perks) so it can
// be serialized after the store lock is released. Must be called with the
// store lock held.
func snapshotRewards(reward *RewardData) RewardData {
	snap := RewardData{Points: 0, Lifetime: 0, Redeemed: make(map[string]bool)}
	if reward != nil {
		snap.Points = reward.Points
		snap.Lifetime = reward.Lifetime
		for perk := range reward.Redeemed {
			if _, known := perkCosts[perk]; known {
				snap.Redeemed[perk] = true
			}
		}
	}
	return snap
}

func handleRewards(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}

	store.mu.RLock()
	snap := snapshotRewards(store.Rewards[username])
	store.mu.RUnlock()
	jsonResponse(w, &snap, 200)
}

func handleRewardsRedeem(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "POST" {
		errorResponse(w, "method not allowed", 405)
		return
	}
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}

	var req struct {
		Perk string `json:"perk"`
		Cost int    `json:"cost"` // ignored; the server-side registry is authoritative
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}

	cost, known := perkCosts[req.Perk]
	if !known {
		errorResponse(w, "unknown perk", 400)
		return
	}
	if cost <= 0 {
		errorResponse(w, "invalid perk cost", 400)
		return
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	reward := store.Rewards[username]
	if reward == nil {
		reward = &RewardData{Points: 0, Lifetime: 0, Redeemed: make(map[string]bool)}
		store.Rewards[username] = reward
	}

	if reward.Points < cost {
		errorResponse(w, "insufficient points", 400)
		return
	}
	if reward.Redeemed[req.Perk] {
		errorResponse(w, "perk already redeemed", 400)
		return
	}

	reward.Points -= cost
	reward.Redeemed[req.Perk] = true
	snap := snapshotRewards(reward)
	jsonResponse(w, &snap, 200)
}

// --- DISCOUNT HANDLERS ---

// discountInvalidReason returns a human-readable reason the code is currently
// invalid (fully used or expired), or "" if it is valid. The expiry date is
// treated as end-of-day so codes remain valid through their last day.
// Must be called with the store lock held.
func discountInvalidReason(d DiscountCode) string {
	if d.Used >= d.MaxUses {
		return "discount code fully used"
	}
	if d.ExpiresAt != "" {
		exp, err := time.Parse("2006-01-02", d.ExpiresAt)
		if err == nil && time.Now().After(exp.Add(24*time.Hour-time.Second)) {
			return "discount code expired"
		}
	}
	return ""
}

// findDiscount returns the index of the matching discount code.
// Must be called with the store lock held.
func findDiscount(code string) (int, bool) {
	for i, d := range store.Discounts {
		if strings.EqualFold(d.Code, code) {
			return i, true
		}
	}
	return -1, false
}

type DiscountListItem struct {
	Code        string  `json:"code"`
	Type        string  `json:"type"`
	Value       float64 `json:"value"`
	MinPurchase float64 `json:"min_purchase"`
	ExpiresAt   string  `json:"expires_at"`
	MaxUses     int     `json:"max_uses"`
	UsedCount   int     `json:"used_count"`
}

func handleDiscountList(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "GET" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	store.mu.RLock()
	list := make([]DiscountListItem, 0, len(store.Discounts))
	for _, d := range store.Discounts {
		if discountInvalidReason(d) != "" {
			continue
		}
		list = append(list, DiscountListItem{
			Code:      d.Code,
			Type:      "percentage",
			Value:     d.Percent,
			ExpiresAt: d.ExpiresAt,
			MaxUses:   d.MaxUses,
			UsedCount: d.Used,
		})
	}
	store.mu.RUnlock()
	jsonResponse(w, list, 200)
}

func handleDiscountValidate(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "POST" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	var req struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}

	store.mu.RLock()
	defer store.mu.RUnlock()

	idx, ok := findDiscount(req.Code)
	if !ok {
		errorResponse(w, "invalid discount code", 400)
		return
	}
	d := store.Discounts[idx]
	if reason := discountInvalidReason(d); reason != "" {
		errorResponse(w, reason, 400)
		return
	}
	jsonResponse(w, map[string]interface{}{
		"valid":   true,
		"percent": d.Percent,
		"code":    d.Code,
	}, 200)
}

func handleDiscountApply(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "POST" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	var req struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}

	store.mu.Lock()
	defer store.mu.Unlock()

	idx, ok := findDiscount(req.Code)
	if !ok {
		errorResponse(w, "invalid discount code", 400)
		return
	}
	d := store.Discounts[idx]
	if reason := discountInvalidReason(d); reason != "" {
		errorResponse(w, reason, 400)
		return
	}
	store.Discounts[idx].Used++
	jsonResponse(w, map[string]interface{}{
		"valid":   true,
		"percent": d.Percent,
		"code":    d.Code,
	}, 200)
}

// --- ADMIN HANDLERS ---

func handleAdminUsers(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}
	if !isAdminUser(username) {
		errorResponse(w, "forbidden", 403)
		return
	}

	if r.Method == "DELETE" {
		// /api/admin/users/{target} -> ["", "api", "admin", "users", "{target}"]
		parts := strings.Split(r.URL.Path, "/")
		if len(parts) < 5 || parts[4] == "" {
			errorResponse(w, "bad path", 400)
			return
		}
		target := parts[4]
		store.mu.Lock()
		targetIdx, ok := store.UsersByUsername[target]
		if !ok {
			store.mu.Unlock()
			errorResponse(w, "user not found", 404)
			return
		}
		if store.Users[targetIdx].Role == "admin" {
			store.mu.Unlock()
			errorResponse(w, "cannot delete admin user", 403)
			return
		}
		// Remove from slice and rebuild index
		store.Users = append(store.Users[:targetIdx], store.Users[targetIdx+1:]...)
		delete(store.UsersByUsername, target)
		// Rebuild index after slice modification
		for uname, idx := range store.UsersByUsername {
			if idx > targetIdx {
				store.UsersByUsername[uname] = idx - 1
			}
		}
		delete(store.Carts, target)
		delete(store.Wishlists, target)
		delete(store.Rewards, target)
		delete(store.Profiles, target)
		for tok, sess := range store.Sessions {
			if sess.Username == target {
				delete(store.Sessions, tok)
			}
		}
		// Drop the user's orders and rebuild the per-user index.
		kept := store.Orders[:0]
		for _, o := range store.Orders {
			if o.Username != target {
				kept = append(kept, o)
			}
		}
		store.Orders = kept
		rebuildOrderIndex()
		store.mu.Unlock()
		jsonResponse(w, map[string]string{"status": "deleted"}, 200)
		return
	}

	if r.Method != "GET" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	store.mu.RLock()
	var users []map[string]string
	for _, u := range store.Users {
		users = append(users, map[string]string{
			"username": u.Username,
			"email":    u.Email,
			"role":     u.Role,
		})
	}
	store.mu.RUnlock()
	jsonResponse(w, users, 200)
}

func handleAdminClearOrders(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}
	if !isAdminUser(username) {
		errorResponse(w, "forbidden", 403)
		return
	}

	if r.Method != "DELETE" {
		errorResponse(w, "method not allowed", 405)
		return
	}
	store.mu.Lock()
	store.Orders = []Order{}
	store.OrdersByUsername = make(map[string][]int)
	store.mu.Unlock()
	jsonResponse(w, map[string]string{"status": "cleared"}, 200)
}

// --- PRODUCT MANAGEMENT (admin) ---

func handleAdminProducts(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}
	if !isAdminUser(username) {
		errorResponse(w, "forbidden", 403)
		return
	}

	if r.Method != "PUT" && r.Method != "DELETE" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	// /api/admin/products/{id} -> ["", "api", "admin", "products", "{id}"]
	parts := strings.Split(r.URL.Path, "/")
	if len(parts) < 5 || parts[4] == "" {
		errorResponse(w, "bad path", 400)
		return
	}
	productID, err := strconv.Atoi(parts[4])
	if err != nil {
		errorResponse(w, "invalid product id", 400)
		return
	}

	if r.Method == "PUT" {
		var updates map[string]interface{}
		if err := json.NewDecoder(r.Body).Decode(&updates); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		store.mu.Lock()
		for i, p := range store.Products {
			if p.ID == productID {
				if v, ok := updates["name"].(string); ok {
					store.Products[i].Name = v
				}
				if v, ok := updates["price"].(float64); ok {
					store.Products[i].Price = v
				}
				if v, ok := updates["currency"].(string); ok {
					store.Products[i].Currency = v
				}
				if v, ok := updates["category"].(string); ok {
					store.Products[i].Category = v
				}
				break
			}
		}
		store.mu.Unlock()
		jsonResponse(w, map[string]string{"status": "updated"}, 200)
		return
	}

	store.mu.Lock()
	for i, p := range store.Products {
		if p.ID == productID {
			store.Products = append(store.Products[:i], store.Products[i+1:]...)
			break
		}
	}
	store.mu.Unlock()
	jsonResponse(w, map[string]string{"status": "deleted"}, 200)
}

// --- INVENTORY ---

func handleInventory(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	jsonResponse(w, map[string]string{"status": "ok"}, 200)
}

// --- HEALTH ---

func handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	jsonResponse(w, map[string]interface{}{
		"status":  "ok",
		"service": "elite-shop-go",
		"version": "5.2 Canary 12",
	}, 200)
}

func handleLanding(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	w.Header().Set("Content-Type", "text/html")
	fmt.Fprintf(w, `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Elite Shop — Go Service</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
               background: #0a0a0a; color: #e0e0e0; display: flex;
               justify-content: center; align-items: center; min-height: 100vh; }
        .card { background: #141414; border: 1px solid #2a2a2a;
                border-radius: 12px; padding: 40px; text-align: center;
                max-width: 400px; width: 90%%; }
        h1 { font-size: 24px; margin-bottom: 16px; color: #fff; }
        .version { font-size: 48px; font-weight: 700; color: #10b981; margin: 16px 0; }
        .label { font-size: 12px; text-transform: uppercase; letter-spacing: 2px;
                 color: #666; margin-top: 12px; }
        .status { display: inline-block; margin-top: 20px; padding: 6px 16px;
                  background: #0a1a0a; color: #10b981; border-radius: 20px;
                  font-size: 13px; font-weight: 500; }
        .info { margin-top: 24px; font-size: 13px; color: #555; line-height: 1.8; }
    </style>
</head>
<body>
    <div class="card">
        <h1>Elite Shop — Go Service</h1>
        <div class="label">Version</div>
        <div class="version">5.2 Canary 12</div>
        <div class="status">&#x25cf; Running</div>
        <div class="info">
            Go / net-http<br>
            Port 3003
        </div>
    </div>
</body>
</html>`)
}

// --- USER PROFILE ---

type UserProfile struct {
	DisplayName string `json:"display_name"`
	Avatar      string `json:"avatar"`
	Bio         string `json:"bio"`
	Theme       string `json:"theme"`
}

func handleProfile(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}

	switch r.Method {
	case "GET":
		store.mu.RLock()
		profile := store.Profiles[username]
		var snap UserProfile
		if profile != nil {
			snap = *profile
		} else {
			snap = UserProfile{DisplayName: username}
		}
		store.mu.RUnlock()
		jsonResponse(w, &snap, 200)
	case "PUT":
		var req UserProfile
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		store.mu.Lock()
		store.Profiles[username] = &req
		store.mu.Unlock()
		jsonResponse(w, req, 200)
	default:
		errorResponse(w, "method not allowed", 405)
	}
}

func handlePasswordChange(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "POST" {
		errorResponse(w, "method not allowed", 405)
		return
	}
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}

	var req struct {
		OldPassword string `json:"old_password"`
		NewPassword string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}
	if len(req.NewPassword) < 8 {
		errorResponse(w, "password must be at least 8 characters", 400)
		return
	}

	// Read the current hash under a read lock, then run bcrypt without any
	// lock held.
	store.mu.RLock()
	curHash, ok := store.UsersByUsername[username]
	var oldHash string
	if ok {
		oldHash = store.Users[curHash].PasswordHash
	}
	store.mu.RUnlock()
	if !ok {
		errorResponse(w, "user not found", 404)
		return
	}
	if !checkPassword(oldHash, req.OldPassword) {
		errorResponse(w, "incorrect current password", 401)
		return
	}
	newHash := hashPassword(req.NewPassword)
	if newHash == "" {
		errorResponse(w, "could not process password", 500)
		return
	}

	store.mu.Lock()
	idx, stillExists := store.UsersByUsername[username]
	if stillExists {
		store.Users[idx].PasswordHash = newHash
	}
	store.mu.Unlock()
	if !stillExists {
		errorResponse(w, "user not found", 404)
		return
	}
	jsonResponse(w, map[string]string{"status": "password updated"}, 200)
}

// --- RECOMMENDATIONS ---

func handleRecommendations(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)

	store.mu.RLock()
	defer store.mu.RUnlock()

	var recommended []Product

	// Score products by rating and review count
	scored := make([]struct {
		product Product
		score   float64
	}, 0)

	for _, p := range store.Products {
		score := p.Rating*10 + float64(p.Reviews)*0.5
		if p.Featured {
			score += 20
		}
		scored = append(scored, struct {
			product Product
			score   float64
		}{product: p, score: score})
	}

	// Sort by score descending using efficient sort
	sort.Slice(scored, func(i, j int) bool {
		return scored[i].score > scored[j].score
	})

	limit := 6
	if len(scored) < limit {
		limit = len(scored)
	}
	for i := 0; i < limit; i++ {
		recommended = append(recommended, scored[i].product)
	}

	jsonResponse(w, map[string]interface{}{
		"recommendations": recommended,
		"strategy":        "popularity",
	}, 200)
}

// --- ANALYTICS ---

type AnalyticsSummary struct {
	TotalOrders    int            `json:"total_orders"`
	TotalRevenue   float64        `json:"total_revenue"`
	TotalUsers     int            `json:"total_users"`
	TotalProducts  int            `json:"total_products"`
	TotalReviews   int            `json:"total_reviews"`
	AvgOrderValue  float64        `json:"avg_order_value"`
	OrdersByStatus map[string]int `json:"orders_by_status"`
	TopProducts    []TopProduct   `json:"top_products"`
	RevenueByDay   []DayRevenue   `json:"revenue_by_day"`
}

type TopProduct struct {
	Name    string  `json:"name"`
	Count   int     `json:"count"`
	Revenue float64 `json:"revenue"`
}

type DayRevenue struct {
	Date    string  `json:"date"`
	Revenue float64 `json:"revenue"`
	Orders  int     `json:"orders"`
}

func handleAnalyticsSummary(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}

	store.mu.RLock()
	defer store.mu.RUnlock()

	isAdmin := false
	for _, u := range store.Users {
		if u.Username == username && u.Role == "admin" {
			isAdmin = true
			break
		}
	}
	if !isAdmin {
		errorResponse(w, "forbidden", 403)
		return
	}

	summary := AnalyticsSummary{
		OrdersByStatus: make(map[string]int),
		TopProducts:    []TopProduct{},
		RevenueByDay:   []DayRevenue{},
	}

	productRevenue := map[string]*TopProduct{}
	dayData := map[string]*DayRevenue{}

	for _, o := range store.Orders {
		summary.TotalOrders++
		summary.TotalRevenue += o.Total
		summary.OrdersByStatus[o.Status]++

		date := o.CreatedAt
		if len(date) >= 10 {
			date = date[:10]
		} else if date == "" {
			date = "unknown"
		}
		if dayData[date] == nil {
			dayData[date] = &DayRevenue{Date: date}
		}
		dayData[date].Revenue += o.Total
		dayData[date].Orders++

		for _, item := range o.Items {
			key := item.Name
			if productRevenue[key] == nil {
				productRevenue[key] = &TopProduct{Name: key}
			}
			productRevenue[key].Count += item.Quantity
			productRevenue[key].Revenue += item.Price * float64(item.Quantity)
		}
	}

	summary.TotalUsers = len(store.Users)
	summary.TotalProducts = len(store.Products)
	summary.TotalReviews = len(store.Reviews)
	summary.TotalRevenue = round2(summary.TotalRevenue)
	if summary.TotalOrders > 0 {
		summary.AvgOrderValue = round2(summary.TotalRevenue / float64(summary.TotalOrders))
	}

	for _, tp := range productRevenue {
		tp.Revenue = round2(tp.Revenue)
		summary.TopProducts = append(summary.TopProducts, *tp)
	}
	for _, dr := range dayData {
		dr.Revenue = round2(dr.Revenue)
		summary.RevenueByDay = append(summary.RevenueByDay, *dr)
	}

	jsonResponse(w, summary, 200)
}

func handleAnalyticsTrack(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	if r.Method != "POST" {
		errorResponse(w, "method not allowed", 405)
		return
	}

	var req struct {
		Event string            `json:"event"`
		Data  map[string]string `json:"data"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		errorResponse(w, "invalid request", 400)
		return
	}
	log.Printf("[ANALYTICS] %s %v", req.Event, req.Data)
	jsonResponse(w, map[string]string{"status": "tracked"}, 200)
}

func handleUserActivity(w http.ResponseWriter, r *http.Request) {
	if r.Method == "OPTIONS" {
		getCors(w, r)
		return
	}
	getCors(w, r)
	username := getSessionUsername(r)
	if username == "" {
		errorResponse(w, "unauthorized", 401)
		return
	}

	switch r.Method {
	case "GET":
		jsonResponse(w, map[string]string{"status": "ok"}, 200)
	case "POST":
		var req struct {
			ProductID int    `json:"product_id"`
			Action    string `json:"action"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			errorResponse(w, "invalid request", 400)
			return
		}
		log.Printf("[ACTIVITY] user=%s action=%s product=%d", username, req.Action, req.ProductID)
		jsonResponse(w, map[string]string{"status": "tracked"}, 200)
	default:
		errorResponse(w, "method not allowed", 405)
	}
}

// --- ROUTING ---

// csrfMiddleware protects the cookie-authenticated API from cross-site
// request forgery by enforcing an origin allowlist on state-changing
// methods. Browsers always send Origin on cross-origin POST/PUT/DELETE;
// requests with neither Origin nor Referer (curl, server-to-server proxies)
// are allowed.
func csrfMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" || r.Method == "PUT" || r.Method == "DELETE" || r.Method == "PATCH" {
			origin := r.Header.Get("Origin")
			if origin == "" {
				if ref := r.Header.Get("Referer"); ref != "" {
					if u, err := url.Parse(ref); err == nil && u.Scheme != "" && u.Host != "" {
						origin = u.Scheme + "://" + u.Host
					}
				}
			}
			if origin != "" && !allowedOrigins[origin] {
				errorResponse(w, "cross-origin request rejected", 403)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func recoveryMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if err := recover(); err != nil {
				log.Printf("[PANIC] %s %s: %v", r.Method, r.URL.Path, err)
				errorResponse(w, "internal server error", 500)
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func requestLogger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sw, r)
		slog.Info("request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", sw.status,
			"duration", time.Since(start).String(),
		)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

type ipRequest struct {
	count    int
	resetAt  time.Time
	lastSeen time.Time
}

var (
	rateLimiterMu      sync.Mutex
	rateLimiterEntries = make(map[string]*ipRequest)
)

const maxRateLimiterEntries = 10000

// isLoopbackOrPrivate reports whether addr is a loopback or RFC1918 address,
// i.e. likely a local reverse proxy whose X-Forwarded-For we may trust.
func isLoopbackOrPrivate(addr string) bool {
	ip := net.ParseIP(addr)
	return ip != nil && (ip.IsLoopback() || ip.IsPrivate())
}

// clientIP determines the client address for rate limiting. X-Forwarded-For /
// X-Real-IP are only trusted when the direct peer is loopback or private
// (a local reverse proxy); otherwise they are fully client-controlled and
// ignored.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if !isLoopbackOrPrivate(host) {
		return host
	}
	if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
		if cand := strings.TrimSpace(strings.Split(fwd, ",")[0]); cand != "" {
			return cand
		}
	}
	if fwd := r.Header.Get("X-Real-IP"); fwd != "" {
		if cand := strings.TrimSpace(fwd); cand != "" {
			return cand
		}
	}
	return host
}

// evictOldestRateEntry removes the least-recently-seen bucket.
// Must be called with rateLimiterMu held.
func evictOldestRateEntry() {
	var oldestKey string
	var oldest time.Time
	first := true
	for k, e := range rateLimiterEntries {
		if first || e.lastSeen.Before(oldest) {
			oldestKey, oldest, first = k, e.lastSeen, false
		}
	}
	if !first {
		delete(rateLimiterEntries, oldestKey)
	}
}

// sweepRateLimiter removes buckets whose window has expired.
// Must be called with rateLimiterMu held.
func sweepRateLimiter(now time.Time) {
	for ip, e := range rateLimiterEntries {
		if now.After(e.resetAt) {
			delete(rateLimiterEntries, ip)
		}
	}
}

// rateLimitWith returns middleware allowing at most limit requests per minute
// per client IP. The bucket key namespaces separate budgets (e.g. the global
// budget vs the much tighter auth brute-force budget) so heavy traffic in one
// class cannot exhaust the other.
func rateLimitWith(limit int, key string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			bucket := key + "|" + clientIP(r)
			now := time.Now()

			rateLimiterMu.Lock()
			entry, ok := rateLimiterEntries[bucket]
			if !ok {
				// At capacity: evict the oldest entry instead of rejecting the
				// newcomer (which would let one attacker lock out new IPs).
				if len(rateLimiterEntries) >= maxRateLimiterEntries {
					evictOldestRateEntry()
				}
				entry = &ipRequest{resetAt: now.Add(time.Minute)}
				rateLimiterEntries[bucket] = entry
			}
			if now.After(entry.resetAt) {
				entry.count = 0
				entry.resetAt = now.Add(time.Minute)
			}
			entry.count++
			entry.lastSeen = now
			limited := entry.count > limit
			rateLimiterMu.Unlock()

			if limited {
				w.Header().Set("Retry-After", "60")
				errorResponse(w, "rate limit exceeded", 429)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// envPositiveInt reads a positive integer override from the environment.
func envPositiveInt(name string, fallback int) int {
	if raw := os.Getenv(name); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			return v
		}
	}
	return fallback
}

var (
	// Global budget: one page load fires 10+ API requests (navbar alone hits
	// /me, /rewards, /discounts, /recommendations, /reviews), and every user
	// behind a NAT or reverse proxy shares one IP. The old hardcoded
	// 100 req/min silently broke sessions under modest parallelism (429s
	// happened before the logger, so they left no trace).
	globalRateLimitRPM = envPositiveInt("ELITE_RATE_LIMIT_RPM", 600)
	// Auth budget: brute-force protection for login/signup/otp endpoints.
	authRateLimitRPM = envPositiveInt("ELITE_AUTH_RATE_LIMIT_RPM", 30)
)

func rateLimit(next http.Handler) http.Handler {
	return rateLimitWith(globalRateLimitRPM, "global")(next)
}

// isLoopbackIP reports whether host is a loopback address (127.0.0.0/8, ::1).
func isLoopbackIP(host string) bool {
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// authRateLimit wraps handlers whose endpoints are brute-force targets.
// Direct loopback callers (local dev, internal tooling, CI/test suites)
// share a single IP and would throttle each other, so they are exempt: in
// the production topology every browser request reaches Go through the
// Next.js proxy, which forwards X-Forwarded-For, so real client IPs are
// always subject to the limit.
func authRateLimit(next http.Handler) http.Handler {
	limited := rateLimitWith(authRateLimitRPM, "auth")(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isLoopbackIP(clientIP(r)) {
			next.ServeHTTP(w, r)
			return
		}
		limited.ServeHTTP(w, r)
	})
}

// sweepStale prunes expired sessions and stale rate-limit buckets. Started
// once from main().
func sweepStale() {
	now := time.Now()

	store.mu.Lock()
	for tok, sess := range store.Sessions {
		if now.Unix() > sess.Expires {
			delete(store.Sessions, tok)
		}
	}
	store.mu.Unlock()

	rateLimiterMu.Lock()
	sweepRateLimiter(now)
	rateLimiterMu.Unlock()
}

func startSweeper(stop <-chan struct{}) {
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				sweepStale()
			case <-stop:
				return
			}
		}
	}()
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("X-XSS-Protection", "1; mode=block")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'")
		if r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	mux := http.NewServeMux()

	// Health & landing
	mux.HandleFunc("/api/health", handleHealth)
	mux.HandleFunc("/", handleLanding)

	// Auth. Login/signup/otp are brute-force targets and get their own tight
	// per-IP budget so probing can't exhaust the global one (or vice versa).
	mux.Handle("/api/auth/signup", authRateLimit(http.HandlerFunc(handleSignup)))
	mux.Handle("/api/auth/login", authRateLimit(http.HandlerFunc(handleLogin)))
	mux.HandleFunc("/api/auth/logout", handleLogout)
	mux.HandleFunc("/api/auth/me", handleMe)
	mux.Handle("/api/auth/send-password", authRateLimit(http.HandlerFunc(handleSendPassword)))

	// Cart
	mux.HandleFunc("/api/cart", handleCart)
	mux.HandleFunc("/api/cart/", handleCartItem)

	// Wishlist
	mux.HandleFunc("/api/wishlist", handleWishlist)
	mux.HandleFunc("/api/wishlist/", handleWishlistItem)

	// Orders
	mux.HandleFunc("/api/orders", handleOrders)
	mux.HandleFunc("/api/orders/", handleOrderItem)

	// Reviews
	mux.HandleFunc("/api/reviews", handleReviews)

	// Questions & answers
	mux.HandleFunc("/api/questions", handleQuestions)
	mux.HandleFunc("/api/questions/", handleQuestionItem)

	// Rewards
	mux.HandleFunc("/api/rewards", handleRewards)
	mux.HandleFunc("/api/rewards/redeem", handleRewardsRedeem)

	// Discounts
	mux.HandleFunc("/api/discounts", handleDiscountList)
	mux.HandleFunc("/api/discounts/validate", handleDiscountValidate)
	mux.HandleFunc("/api/discounts/apply", handleDiscountApply)

	// Admin
	mux.HandleFunc("/api/admin/users", handleAdminUsers)
	mux.HandleFunc("/api/admin/users/", handleAdminUsers)
	mux.HandleFunc("/api/admin/orders", handleAdminClearOrders)
	mux.HandleFunc("/api/admin/products", handleAdminProducts)
	mux.HandleFunc("/api/admin/products/", handleAdminProducts)

	// Profile
	mux.HandleFunc("/api/profile", handleProfile)
	mux.HandleFunc("/api/profile/password", handlePasswordChange)

	// Recommendations
	mux.HandleFunc("/api/recommendations", handleRecommendations)

	// Analytics
	mux.HandleFunc("/api/analytics/summary", handleAnalyticsSummary)
	mux.HandleFunc("/api/analytics/track", handleAnalyticsTrack)

	// Activity tracking
	mux.HandleFunc("/api/activity", handleUserActivity)

	// Inventory
	mux.HandleFunc("/api/inventory", handleInventory)

	slog.Info("Go backend starting", "addr", ":3003", "go_version", runtime.Version())
	server := &http.Server{
		Addr:              ":3003",
		Handler:           recoveryMiddleware(securityHeaders(csrfMiddleware(requestLogger(rateLimit(mux))))),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       30 * time.Second,
	}

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)

	sweeperStop := make(chan struct{})
	startSweeper(sweeperStop)

	go func() {
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("Server failed: %v", err)
		}
	}()

	<-quit
	close(sweeperStop)
	log.Println("Shutting down server...")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := server.Shutdown(ctx); err != nil {
		log.Printf("Server forced to shutdown: %v", err)
	}

	log.Println("Server exited cleanly")
}
