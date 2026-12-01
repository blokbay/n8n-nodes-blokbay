# Changelog

## 0.1.1 (2026-12-01)

- Package description and keywords only (crypto payment gateway, USDT, USDC, Bitcoin payments). No code changes.

## 0.1.0 (2026-11-26)

- Blokbay API credential (API URL, secret key, webhook signing secret) with a credential test.
- Blokbay node: Invoice (Create, Get, Get by External Reference, Void) and Payment (Create, Get).
- Blokbay Trigger node: signed webhooks with signature check, event filter, repeated event filter and fresh copy read from the API.
