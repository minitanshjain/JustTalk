# JustTalk

JustTalk is a real-time messaging application built with Node.js, Express, Socket.IO and SQLite. The interface is a responsive dark-purple web app.

## Features in this starter

- Public username/email registration and login
- Password hashing with bcrypt
- Signed JWT sessions
- Direct-message conversations
- Live message delivery with Socket.IO
- Typing indicators and online presence
- Message history
- User search and profile editing
- Basic friend requests
- SQLite persistence
- Upload endpoint with an 8 MB limit for images, PDF and text files
- Responsive desktop and mobile layout

This is a working foundation, not a claim that every advanced Discord-style feature is already implemented. Group servers/channels, roles and permissions, moderation dashboards, voice/video, end-to-end encryption, push notifications, and message reactions are not included yet.

## Requirements

- Node.js 20 or newer
- npm
- A host that supports persistent disk storage and WebSockets

## Run locally

1. Install Node.js.
2. Clone this repository.
3. Run `npm install`.
4. Copy `.env.example` to `.env`.
5. Set a long random `JWT_SECRET` (at least 32 characters).
6. Run `npm start`.
7. Open `http://localhost:3000`.

The server creates the data and uploads directories automatically. The SQLite database is stored in `data/justtalk.db` by default.

## Environment variables

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | HTTP port | `3000` |
| `JWT_SECRET` | Secret used to sign sessions | Required |
| `DATA_DIR` | Persistent application data directory | `./data` |
| `DB_PATH` | SQLite database file | `./data/justtalk.db` |
| `UPLOAD_DIR` | Uploaded file directory | `./data/uploads` |
| `CORS_ORIGIN` | Allowed browser origin | permissive |

## Deployment notes

Use a Node.js service with WebSocket support and a persistent disk. Configure the environment variables in the hosting dashboard; never commit your real `.env` file or JWT secret.

The project currently uses `better-sqlite3`, which includes a native Node addon. Some WebAssembly-focused or restricted hosts may not support that addon. Confirm that the chosen host supports native Node modules and persistent storage before deploying. A successful GitHub commit does not mean the app has been deployed or tested on the host.

## Health check

`GET /api/health` returns a small JSON status response.

## Security notes

- Use HTTPS in production.
- Use a unique, random JWT secret.
- Back up the persistent database and uploads.
- Review hosting limits and privacy requirements before inviting other people.
- This starter does not yet include account verification, password reset, advanced moderation, or end-to-end encryption.