# ChatGPT Official Integration, Branding Package & OpenAI Directory Submission

- **Product:** NAS Agent Pro (2NAS)
- **Publisher:** NAS CodeWorks (`https://nascw.net`)
- **Product Portal & Relay Origin:** `https://agent.nascw.net`
- **Version:** 0.4.1
- **MCP Endpoint:** `https://agent.nascw.net/mcp`
- **Activation Portal:** `https://agent.nascw.net/activate`
- **Downloads:** `https://agent.nascw.net/downloads`
- **Privacy Policy:** `https://agent.nascw.net/privacy`
- **Terms of Service:** `https://agent.nascw.net/terms`
- **Support:** `https://agent.nascw.net/support`
- **Live Hosted Icons:** `https://agent.nascw.net/icon.png` (256x256 PNG), `https://agent.nascw.net/favicon.ico` (multi-size ICO), `https://agent.nascw.net/icon.svg` (SVG mark)

## Canonical Icon Provenance
- **Bundled Portable Plugin Asset:** `integrations/chatgpt/assets/icon.png`
- **Source:** Unmodified byte-for-byte copy of `ui/public/nasai/nasai-app-icon.png`
- **SHA-256:** `85d406b6860631a39e8afb085a80fd63157deb5befac919780966a89f13c9712`
- **Portal Favicon Source:** `ui/build/nas-agent-pro.ico` (SHA-256 `618d0c4db6642ada9099e630d991e4501509ec9a3799f67a13c6c19c2b9ce44a`), served at `/favicon.ico`, `/favicon.png`, `/icon.png`, and `/apple-touch-icon.png` on `https://agent.nascw.net`.

## Authentication (OAuth 2.1 + PKCE S256)
- Protected Resource Metadata (RFC 9728): `https://agent.nascw.net/.well-known/oauth-protected-resource/mcp` (advertises `resource_name: "NAS Agent Pro (2NAS)"` and `scopes_supported: ["mcp:use"]`)
- Authorization Server Metadata (RFC 8414): `https://agent.nascw.net/.well-known/oauth-authorization-server`
- Dynamic Client Registration: `https://agent.nascw.net/register`
- Authorization Endpoint: `https://agent.nascw.net/authorize` (displays the official NAS Agent Pro icon and favicon)
- Token Endpoint: `https://agent.nascw.net/token`
- Allowed Redirect Hosts: `chatgpt.com`, `chat.openai.com`, `platform.openai.com`, `claude.ai`, plus loopback (`localhost`, `127.0.0.1`, `[::1]`)

## Package Contents (`integrations/chatgpt/`)
- `plugin.json` — OpenAI Portable Agent Plugin manifest (`schema_version: "v1"`) with `extensions["com.openai"].interface` (`displayName`, `developerName`, `logo`, `composerIcon`, `websiteURL`, `privacyPolicyURL`, `termsOfServiceURL`).
- `mcp.json` — Streamable HTTP MCP server declaration pointing to `https://agent.nascw.net/mcp` with OAuth 2.1 + PKCE (`mcp:use`).
- `assets/icon.png` — Canonical unmodified NAS Agent Pro icon (SHA-256 `85d406b6860631a39e8afb085a80fd63157deb5befac919780966a89f13c9712`).
- `mcp-connector.json` — Structured connector metadata for directory & verification tooling (`protocol_versions`: `2026-07-28`, `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`).

## 1. Custom MCP Connector Setup & Icon Refresh in ChatGPT
If an existing custom connector in ChatGPT still points to the former `workers.dev` URL or shows a generic/cached icon:
1. Ensure the latest relay Worker is deployed to `https://agent.nascw.net` so `/favicon.ico`, `/icon.png`, `/authorize`, and `/.well-known/oauth-protected-resource/mcp` serve the canonical icon and metadata.
2. Open ChatGPT → **Settings → Apps / Connectors**.
3. If the existing connector points to `nas-agent-relay.sufianaser.workers.dev/mcp`, edit or remove and re-add it using the official URL **`https://agent.nascw.net/mcp`** (Authentication: **OAuth**; Name: **NAS Agent Pro**).
4. Complete the OAuth 2.1 authorization flow (approve the 8-character pairing code inside NAS Agent Pro on your PC).
5. Use **Refresh tools** (or recreate the custom connector entry if ChatGPT caches the old favicon) so ChatGPT re-fetches host icon metadata from `https://agent.nascw.net/icon.png` and `/favicon.ico`.

## 2. Portable Agent Plugin ZIP Upload (OpenAI Developer Platform)
To upload or publish NAS Agent Pro as an OpenAI Portable Agent Plugin:
1. Zip the contents of `integrations/chatgpt/` so `plugin.json`, `mcp.json`, and `assets/icon.png` sit at the archive root (exclude `SUBMISSION.md` and `mcp-connector.json` if the validator expects only portable plugin files):
   ```powershell
   Compress-Archive -Path integrations\chatgpt\plugin.json, integrations\chatgpt\mcp.json, integrations\chatgpt\assets -DestinationPath release\nas-agent-pro-chatgpt-plugin.zip -Force
   ```
2. Sign in to the **OpenAI Developer Platform → Plugins Dashboard** (`https://platform.openai.com` / OpenAI Plugins Dashboard) with the NAS CodeWorks publisher account.
3. Choose **Upload / Create Plugin** and upload the ZIP archive. Confirm the preview shows **NAS Agent Pro** by **NAS CodeWorks**, the canonical `assets/icon.png` logo/composer icon, and the `https://agent.nascw.net/mcp` OAuth endpoint.
4. Test the uploaded plugin in a ChatGPT session (completing OAuth 2.1 + 8-character device pairing), then submit for OpenAI review after accepting the Publisher Agreement.

## Local-Execution & Desktop-Only Eligibility Notice
NAS Agent Pro executes authorized actions on the user's own Windows or macOS machine via a local companion app. The Cloudflare Workers relay (`https://agent.nascw.net`) only authenticates OAuth 2.1 sessions and forwards TLS-encrypted MCP RPC frames to the user's paired device; it does not store user files and does not bypass OpenAI's local-execution / desktop-only review requirements.

## Submission Status
- Portable Plugin package (`plugin.json`, `mcp.json`, canonical `assets/icon.png`), live OAuth 2.1 + MCP endpoint, branding assets, and policy URLs are **ready for OpenAI review**.
- **Owner Action Required for Public Directory Listing:** Uploading to the OpenAI Developer Platform Plugins Dashboard, accepting OpenAI's Publisher Agreement, and completing OpenAI's review require the publisher's authenticated OpenAI account. Until listed publicly, users connect directly via ChatGPT Settings → Apps / Connectors → Add custom MCP server (`https://agent.nascw.net/mcp`).
