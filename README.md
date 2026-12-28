# ⚙️ NextRide Backend — Event-Driven Microservices Platform

A scalable, high-performance **6-microservice Node.js + TypeScript** backend powering **NextRide**, designed with **RabbitMQ event-driven decoupling**, **Socket.IO real-time GPS & chat**, **MongoDB Geospatial (`2dsphere`) partner matching**, **Razorpay online/COD payment verification**, **Gemini AI reply intelligence**, and **Dockerized CI/CD** deployment.

---

## 🏗️ System Architecture

```text
                        ┌───────────────────────────────┐
                        │  Next.js BFF Proxy & Browser  │
                        └───────────────┬───────────────┘
                                        │
        ┌───────────────┬───────────────┼───────────────┬───────────────┐
        ▼               ▼               ▼               ▼               ▼
 ┌─────────────┐ ┌─────────────┐ ┌─────────────┐ ┌─────────────┐ ┌─────────────┐
 │ Auth :5000  │ │ Ride :5002  │ │Booking :5005│ │Realtime:5004│ │ Utils :5003 │
 └──────┬──────┘ └──────┬──────┘ └──────┬──────┘ └──────▲──────┘ └──────▲──────┘
        │               │               │               │               │
        └───────────────┴───────┬───────┴───────────────┘               │
                                ▼                                       │
                     ┌─────────────────────┐                            │
                     │  RabbitMQ (AMQPS)   ├────────────────────────────┘
                     └──────────┬──────────┘
                                ▼
                     ┌─────────────────────┐
                     │ Notification :5001  │ ──► Brevo HTTPS API / SMTP
                     └─────────────────────┘
```

All 6 services share **gzip compression (`compression`)**, strict **CORS origin validation (`FRONTEND_URL`)**, isolated **MongoDB** collections/schemas, `/health` readiness probes, graceful `SIGTERM`/`SIGINT` shutdown hooks, and **single-flight RabbitMQ connection locking (`connectingPromise`)**.

---

## 📦 Microservices Breakdown

### 1. 🔐 Auth Service (`Port 5000`) — `services/auth`
Identity, RBAC, geospatial partner discovery, and Video KYC lifecycle orchestration.
- **User & Auth:** Email/password registration (`bcryptjs` hashing), login (`JWT` 7-day tokens), **Google OAuth verification** via `google-auth-library`, logout cookie clearing, and `/current-user` hydration.
- **Geospatial Partner Matching (`POST /get-partnet-with-in-5km`):**
  - Uses MongoDB `2dsphere` index (`location`) to find online, free, verified partners within configurable radius (`maxDistance`), then cross-validates approved vehicle type & pricing via internal Ride Service RPC (`serviceSecret`).
- **Partner Onboarding & Video KYC State Machine:**
  - Consumes RabbitMQ updates from Ride & Notification services (`PARTNER_ONBOARDING_UPDATED`, `EMAIL_VERIFIED`, `FINAL_APPROVED`, `FINAL_REJECT`, `USER_LOCATION_UPDATED`).
  - Admin partner review (`approve` / `reject` with reason), live Video KYC room lifecycle (`start`, `result`, `re-apply`), and saved **Family Safety Email** (`POST /add-family-email`).
- **Rate Limiting:** Sliding in-memory IP rate limiters on `/register`, `/login`, `/google-login` (`30 req / 15 min`) and `/get-partnet-with-in-5km` (`60 req / min`).

---

### 2. 📖 Booking Service (`Port 5005`) — `services/booking`
Core ride booking engine, Razorpay payments, Drop OTP settlement, live family tracking, and Admin revenue analytics.
- **Booking Lifecycle & Concurrency Safety:**
  - Create booking (`POST /create-booking`), partner accept (`PATCH /accept/:bookingId`) / reject (`PATCH /reject/:bookingId`), user & partner cancellation workflows, and ride start (`PATCH /start-ride/:bookingId`).
  - Emits real-time events over RabbitMQ to `Realtime Service` (`notify-partner`, `notify-user-by-partner`).
- **Razorpay Online & COD Settlement:**
  - Creates Razorpay orders (`POST /create-payment-online-order`) and COD reservations (`POST /create-payment-cod-order`).
  - **HMAC-SHA256 Signature & Webhook Verification:** Validates `/verify-payment` using `crypto.timingSafeEqual` and `/razorpay/webhook` against raw request buffers (`rawBody`).
- **Cryptographic Drop OTP Completion:**
  - Generates 4-digit OTP via `crypto.randomInt(1000, 10000)` (`POST /generate-drop-otp/:bookingId`) with 10-minute expiry & 5-attempt brute-force lockout (`429`).
  - Atomic MongoDB update (`findOneAndUpdate`) prevents double-completion, calculates **10% Admin Commission** & **90% Partner Payout**, and notifies user in real time.
- **Family Safety Live Tracking:**
  - Generates unique tracking token (`liveShareToken`) automatically on ride start or manually via `POST /share-ride/:bookingId` and publishes `RIDE_SAFETY_SHARE_EMAIL` to Notification Service.
  - Public endpoint `GET /public/track/:token` streams live trip state and **automatically redacts addresses, coordinates, and phone numbers** once a ride completes, cancels, or expires.
- **Admin Revenue Analytics (`GET /admin/dashboard`):**
  - High-speed MongoDB `$match`/`$group` aggregation pipelines (overall commission, today's revenue, 7-day rolling revenue, gross fare, partner payouts, completion vs. cancellation analytics, top/worst partners, latest 20 settlements) cached in memory for **60 seconds** and invalidated automatically on ride completion or cancellation.

---

### 3. 🚗 Ride Service (`Port 5002`) — `services/ride`
Vehicle registration, partner onboarding documents/banking, pricing, and admin final review.
- **Vehicle & Onboarding Management:**
  - Vehicle creation & update (`/add-edit-vehicle`) with Indian plate regex validation (standard & BH series) and global number uniqueness checks.
  - Partner bank details (`/add-bank-details`, `/bank-details`) with IFSC & mobile regex checks.
- **Dual Direct + Fallback Media Pipeline (`/add-documents`, `/add-edit-partner-price-details`):**
  - Accepts validated direct Cloudinary `{ public_id, url }` JSON assets (zero Base64 memory overhead on Node/Render) while maintaining backward-compatible `multer` fallback.
  - Automatically publishes `media.delete` cleanup events to RabbitMQ when old documents or vehicle photos are replaced.
- **High-Speed Vehicle Lookup Cache:**
  - Internal endpoint `POST /get-vehicle-by-vehicle-type` (protected by `verifyInternalCommunication`) caches approved vehicles by type in memory for **20 seconds** (`rideCache`) and invalidates immediately on vehicle updates, pricing edits, or admin approvals/rejections.
- **Admin Vehicle Review:** Pending vehicle queue, full partner verification bundle (`/admin/partner-full-details/:userId`), and final approval/rejection publishing onboarding step updates (`step: 7` / `step: 5`).

---

### 4. 📡 Realtime Service (`Port 5004`) — `services/realtime`
Low-latency bidirectional WebSocket hub, live GPS streamer, persisted chat, and Gemini AI suggestions.
- **Authenticated Socket.IO (`/`) & Public Track Namespace (`/track`):**
  - Default namespace verifies JWT via `socketAuth`, assigns users to personal rooms, broadcasts online status (`USER_ONLINE`), and tracks live GPS (`user:location:update` -> `USER_LOCATION_UPDATED`).
  - Dedicated `/track` namespace verifies `bookingId + liveShareToken` against MongoDB before joining `JOIN_TRACK_ROOM` — streaming live partner & passenger locations to `/track/[token]` watchers without needing user login.
- **Persisted Real-Time Chat + AI Reply Suggestions:**
  - Real-time `SEND_MESSAGE` persisted in MongoDB `ChatMessage` and pushed immediately to recipient room.
  - `POST /chat/ai-suggestions` (rate-limited at `20 req / min` per IP) uses **`@google/generative-ai` (Gemini)** to generate contextual quick-reply suggestions from recent conversation messages.
- **RabbitMQ Consumers:** Consumes `notify-partner`, `notify-user-by-partner`, `video-kyc`, `final-review`, and `map` location updates to push live UI state to drivers and passengers instantly.

---

### 5. 🔔 Notification Service (`Port 5001`) — `services/notification`
OTP verification, transactional email delivery, and Safety Alert consumer.
- **Resilient Dual Email Transport:**
  - Uses **Brevo Transactional Email HTTPS API (`https://api.brevo.com/v3/smtp/email`)** when `BREVO_API_KEY` is present (avoiding Render Free Tier outbound SMTP port blocks), with **Nodemailer SMTP** fallback.
- **OTP & Safety Pipelines:**
  - Rate-limited `/create-otp`, `/verify-otp`, `/send-message` (`15 req / 15 min` per IP+path), publishing `EMAIL_VERIFIED` back to Auth Service over RabbitMQ.
  - RabbitMQ consumer (`safety.consumer.ts`) listens on `safety.email` and dispatches formatted HTML **Live Ride Tracking** emails to family members.

---

### 6. 🛠️ Utils Service (`Port 5003`) — `services/utils`
Signed Cloudinary media gateway and background media cleanup worker.
- **Direct Upload Signing (`POST /api/v1/cloudinary/signature`):**
  - Authorizes either authenticated users (`Bearer` HS256 JWT verified natively via `node:crypto`) or internal services (`x-service-secret` with `crypto.timingSafeEqual`).
  - Generates short-lived SHA-1 Cloudinary upload signatures restricted to allowed folder prefixes (`nextride`, `nextride/documents`, `nextride/vehicles`), keeping `CLOUDINARTY_API_SECRET` strictly server-side.
- **Legacy & Cleanup Support:** Provides internal `/upload`, `/upload-multiple`, and `/delete` routes, plus RabbitMQ `onboarding.consumer.ts` listening to `media.delete` to asynchronously purge replaced Cloudinary assets.

---

## 🛡️ Backend Security Highlights

- **Internal Service-to-Service Auth:** All `/internal/*` and cross-service RPC endpoints enforce `x-service-secret` / `COMMUNICATION_SECRET` checks using constant-time `crypto.timingSafeEqual` comparisons.
- **Strict RBAC & JWT Enforcement:** Shared `isAuth` and `requireRole("admin" | "partner")` middleware across Express routes; `JWT_SECRET` is strictly required at startup (fail-fast).
- **Rate Limiting & Brute-Force Protection:** Per-IP rate limiters on auth, geospatial search, OTP endpoints, and Gemini AI suggestions; Drop OTP locked after 5 failed guesses (`429`).
- **Payment Integrity:** Razorpay checkout signatures and webhooks verified with `HMAC-SHA256` + `timingSafeEqual` and amount/order ownership checks before confirming bookings.
- **Input & Media Validation:** Strict regex checks on phone numbers, IFSC codes, Indian vehicle numbers, allowed Cloudinary URL prefixes (`https://res.cloudinary.com/`), and file types.

---

## ⚡ Performance & Resource Efficiency

Why this backend runs smoothly even on **free-tier cloud instances (Render + CloudAMQP + MongoDB Atlas)** without Redis:

1. **Zero-Redis In-Memory TTL Caches:** `ride` (`20s` vehicle lookup cache) and `booking` (`60s` admin analytics cache) eliminate redundant database queries and heavy aggregations, with immediate cache invalidation on writes.
2. **Gzip Response Compression:** `compression()` enabled on all 6 Express services cuts JSON response size significantly over mobile networks.
3. **Zero Backend Upload Bottlenecks:** Direct browser-to-Cloudinary signed uploads eliminate multi-hop Base64 transfers (`Next.js -> Ride -> Utils -> Cloudinary`), preventing memory spikes and HTTP timeouts.
4. **RabbitMQ Connection Locking:** All RabbitMQ publishers/consumers use shared `connectingPromise` singletons so concurrent requests never open duplicate AMQPS channels or hit CloudAMQP connection limits.
5. **Lean Production Docker Images:**
   - Unused heavy packages (`googleapis`, `next-auth`, `redis`, unused `nodemailer`/`razorpay`/`multer`/`datauri`) removed across service `package.json` files.
   - Multi-stage `node:22-alpine` Dockerfiles use `npm ci`, `ENV NODE_ENV=production`, `npm ci --omit=dev`, and `npm cache clean --force`.

---

## 🐳 Docker & CI/CD Structure

```text
services/
├── auth/          # Port 5000 | Dockerfile + .dockerignore
├── notification/  # Port 5001 | Dockerfile + .dockerignore
├── ride/          # Port 5002 | Dockerfile + .dockerignore
├── utils/         # Port 5003 | Dockerfile + .dockerignore
├── realtime/      # Port 5004 | Dockerfile + .dockerignore
└── booking/       # Port 5005 | Dockerfile + .dockerignore
```

Each service builds independently via `npm run build` (`tsc`) and runs with `npm start` (`node dist/index.js`), supporting automated Docker Hub image pushes and Render deploy hooks via `.github/workflows/`.

---

## 🔑 Core Environment Variables Summary

| Service(s) | Required Env Variables |
| :--- | :--- |
| **All Services** | `PORT`, `MONGO_URL`, `JWT_SECRET`, `FRONTEND_URL`, `RABBITMQ_URL` |
| **Internal RPC (`auth`, `booking`, `ride`, `utils`)** | `COMMUNICATION_SECRET`, `SERVICE_SECRET`, `AUTH_SERVICE_URL`, `RIDE_SERVICE_URL`, `NOTIFICATION_SERVICE_URL`, `CLOUDINARY_SERVICE_URL` |
| **Booking** | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` |
| **Auth** | `GOOGLE_CLIENT_ID` |
| **Notification** | `BREVO_API_KEY`, `BREVO_SENDER_EMAIL` (or `WEBSITE_EMAIL`, `EMAIL_PASSWORD`) |
| **Realtime** | `GEMINI_API_KEY` |
| **Utils** | `CLOUDINARTY_CLOUD_NAME`, `CLOUDINARTY_API_KEY`, `CLOUDINARTY_API_SECRET` |

---

## 🚀 Local Setup (Per Service)

```bash
cd services/<service-name>
npm install
npm run build
npm run dev   # or npm start
```

---

## 👨‍💻 Developer

**Bhuvan Kumar** — [GitHub (@Bhuvankumar32085)](https://github.com/Bhuvankumar32085)
